import { createHmac, timingSafeEqual } from "node:crypto";
import { createServiceClient } from "./auth";
import { withCharacterCheckpoints } from "./character-checkpoints";
import { prepareIndexedCharacterMemory, characterReplyMemory, CHARACTER_MEMORY_POLICY, type IndexedCharacterMemory } from "./character-memory";
import { generateCharacterReply, characterReplyAvailability, type CharacterSnapshot } from "./character-chat-ai";
import { characterTrialLimit, type CharacterTurn } from "./character-chat";
import { characterFailureDetails } from "./character-chat-diagnostics";
import { captureServerEvent } from "./posthog-server";
import { CHARACTER_CHAT_ENABLED } from "./character-chat-feature";

interface Work {
  id: string; kind: "memory" | "chat"; user_id: string; project_id: string; character_id: string;
  conversation_id: string; target_revision: number; memory_id: string; lease_token: string;
  checkpoints: Record<string, unknown>; payload: { name: string; snapshot: CharacterSnapshot; message: string };
}

export function characterWorkerToken() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Character worker is not configured");
  return createHmac("sha256", key).update("xvault:character-worker:v1").digest("hex");
}
export function isCharacterWorkerAuthorized(header: string | null) {
  const actual = header?.replace(/^Bearer /, "") ?? "";
  if (!/^[a-f0-9]{64}$/.test(actual)) return false;
  return timingSafeEqual(Buffer.from(actual), Buffer.from(characterWorkerToken()));
}

/** Runs independently of the initiating browser; cron reclaims interrupted leases. */
export async function runCharacterWorker(requestId?: string, budgetMs = 130000) {
  if (!CHARACTER_CHAT_ENABLED) return { completed: 0 };
  const db = createServiceClient();
  const deadline = Date.now() + budgetMs;
  let completed = 0;
  while (Date.now() < deadline - 5000) {
    const claimed = await db.rpc("claim_character_work", { p_id: requestId ?? null, p_capacity: Math.max(1, Math.min(16, Number(process.env.CHARACTER_WORKER_CONCURRENCY) || 4)) });
    if (claimed.error) throw new Error("Character job claim failed");
    if (!claimed.data) break;
    const job = claimed.data as Work;
    const started = performance.now();
    const initialCheckpoints = Object.keys(job.checkpoints).length;
    const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now() - 3000));
    try {
      const head = await db.from("projects").select("character_story_revision").eq("id", job.project_id).eq("user_id", job.user_id).single();
      if (head.error) throw new Error("Character revision lookup failed");
      if (Number(head.data.character_story_revision) !== Number(job.target_revision)) throw new Error("Character story changed");
      const result = await withCharacterCheckpoints({ values: job.checkpoints, save: async (key, value, step) => {
        const saved = await db.rpc("checkpoint_character_work", { p_id: job.id, p_token: job.lease_token, p_key: key, p_value: value, p_step: step });
        if (saved.error || saved.data !== true) throw new Error("Character job lease lost");
      } }, async () => {
        if (job.kind === "memory") {
          const prior = await db.from("character_work").select("result, created_at").eq("kind", "memory").eq("user_id", job.user_id)
            .eq("character_id", job.character_id).eq("policy", CHARACTER_MEMORY_POLICY).eq("status", "ready")
            .lt("target_revision", job.target_revision).order("target_revision", { ascending: false }).limit(1).maybeSingle();
          if (prior.error) throw new Error("Character memory lookup failed");
          let previous = prior.data?.result as IndexedCharacterMemory | undefined;
          if (previous) {
            const reports = await db.from("character_chat_reports").select("turn_id").eq("user_id", job.user_id).gte("created_at", prior.data!.created_at).limit(1);
            if (reports.error) throw new Error("Character report lookup failed");
            if (reports.data?.length) previous = undefined;
          }
          return prepareIndexedCharacterMemory(job.payload.name, job.payload.snapshot, previous, signal);
        }
        const [memoryResult, recentResult, recallResult, reportResult] = await Promise.all([
          db.from("character_work").select("result,status,target_revision").eq("id", job.memory_id).eq("user_id", job.user_id).eq("character_id", job.character_id).single(),
          db.from("character_chat_turns").select("id,user_text,reply,story_revision,created_at,initiated_by_character").eq("conversation_id", job.conversation_id).eq("status", "accepted").order("created_at", { ascending: false }).limit(24),
          db.rpc("search_character_relationship", { p_user_id: job.user_id, p_conversation_id: job.conversation_id, p_query: job.payload.message }),
          db.from("character_chat_reports").select("turn_id").eq("user_id", job.user_id),
        ]);
        for (const query of [memoryResult, recentResult, recallResult, reportResult]) if (query.error) throw new Error("Character context lookup failed");
        if (!memoryResult.data || memoryResult.data.status !== "ready" || Number(memoryResult.data.target_revision) !== Number(job.target_revision)) throw new Error("Character memory revision mismatch");
        const reported = new Set(reportResult.data?.map(report => report.turn_id));
        const history = [...new Map<string, CharacterTurn>([...(recentResult.data ?? []), ...(recallResult.data ?? [])]
          .filter((turn: CharacterTurn) => !reported.has(turn.id)).map((turn: CharacterTurn) => [turn.id, turn])).values()]
          .sort((a, b) => a.created_at.localeCompare(b.created_at));
        let memory = memoryResult.data.result as IndexedCharacterMemory;
        // Upgrade older ready artifacts once. Rechecking consciousness on
        // every message adds another provider round-trip to a warm chat.
        if (!memory.packet.reply_availability) {
          const snapshot = await db.rpc("character_story_snapshot", { p_project_id: job.project_id, p_user_id: job.user_id });
          if (snapshot.error || !snapshot.data) throw new Error("Character snapshot lookup failed");
          if (Number(snapshot.data.revision) !== Number(job.target_revision)) throw new Error("Character story changed");
          const availability = await characterReplyAvailability(memory.packet, signal, snapshot.data as CharacterSnapshot);
          memory = { ...memory, packet: { ...memory.packet, reply_availability: availability } };
          const cached = await db.from("character_work").update({ result: memory }).eq("id", job.memory_id)
            .eq("user_id", job.user_id).eq("status", "ready").eq("target_revision", job.target_revision);
          if (cached.error) throw new Error("Character availability cache failed");
        }
        if (memory.packet.reply_availability === "unconscious") throw new Error("Character is currently unconscious");
        const packet = await characterReplyMemory(memory, job.payload.message, history, signal);
        return { reply: await generateCharacterReply(packet, history, job.payload.message, signal) };
      });
      const saved = await db.rpc("complete_character_work", { p_id: job.id, p_token: job.lease_token, p_result: result });
      if (saved.error) throw new Error("Character result commit failed");
      if (saved.data?.error) {
        await db.rpc("release_character_work", { p_id: job.id, p_token: job.lease_token, p_error: saved.data.error, p_retry: false });
      } else {
        completed++;
        await captureServerEvent(job.user_id, "character_work_completed", { source: "server", feature: "character_chat", request_id: job.id,
          work_kind: job.kind, memory_policy: CHARACTER_MEMORY_POLICY, elapsed_ms: Math.round(performance.now() - started),
          checkpoint_hits: initialCheckpoints, release: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 40) ?? "local" }).catch(() => {});
      }
    } catch (error) {
      const revision = await db.from("projects").select("character_story_revision").eq("id", job.project_id).eq("user_id", job.user_id).maybeSingle();
      const changed = revision.data && Number(revision.data.character_story_revision) !== Number(job.target_revision);
      const details = characterFailureDetails(error);
      const message = error instanceof Error ? error.message : "";
      const userError = message === "Character is currently unconscious" ? "character_unconscious" : message.startsWith("Write some story prose") ? "empty_story" : message.startsWith("There is not enough supported") ? "no_personal_history" : message.startsWith("This manuscript is larger") ? "story_too_large" : undefined;
      const code = changed ? "story_changed" : signal.aborted ? "worker_yield" : userError ?? (typeof details.error_code === "string" ? details.error_code : "provider_unavailable");
      const progress = Object.keys(job.checkpoints).length > initialCheckpoints;
      const released = await db.rpc("release_character_work", { p_id: job.id, p_token: job.lease_token, p_error: code, p_retry: !userError, p_progress: progress });
      if (released.error) throw new Error("Character job release failed");
      await captureServerEvent(job.user_id, "character_work_failed", { source: "server", feature: "character_chat", request_id: job.id,
        work_kind: job.kind, elapsed_ms: Math.round(performance.now() - started), ...details, error_code: code, checkpoint_progress: progress }).catch(() => {});
      if (signal.aborted) break;
      // The release RPC deliberately backs off for five seconds. Keep this
      // worker alive for that retry rather than abandoning it until cron or
      // another conversation happens to wake it. Completed stages are reused.
      if (!userError && !changed && Date.now() < deadline - 10000) await new Promise(resolve => setTimeout(resolve, 5100));
    }
  }
  return { completed };
}

export const characterQueueTrialLimit = () => characterTrialLimit(process.env.CHARACTER_CHAT_TRIAL_LIMIT);
