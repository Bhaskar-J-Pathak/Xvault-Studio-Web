import { NextRequest, after } from "next/server";
import { createServiceClient } from "@/lib/auth";
import { characterOwner, characterUUID, characterServiceError } from "@/lib/character-chat-server";
import { characterAccess, characterTrialLimit, isCharacterPacket, characterPacketForRefresh, type CharacterTurn } from "@/lib/character-chat";
import { prepareCharacterPacket, generateCharacterReply, characterStoryFingerprint, type CharacterSnapshot } from "@/lib/character-chat-ai";

import { characterEventResponse } from "@/lib/character-chat-transport";
import { characterFailureDetails } from "@/lib/character-chat-diagnostics";
import { captureServerEvent } from "@/lib/posthog-server";

export const maxDuration = 180;

/** Recover only this owned request after its event-stream connection is lost. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ characterId: string }> }) {
  try {
    const { characterId } = await params;
    const requestId = request.nextUrl.searchParams.get("requestId");
    if (!characterUUID(characterId) || !characterUUID(requestId)) return Response.json({ error: "Invalid request." }, { status: 400 });
    const owner = await characterOwner(request.nextUrl.searchParams.get("projectId") ?? "");
    if (owner.error) return owner.error;
    const admin = createServiceClient();
    const conversation = await admin.from("character_conversations").select("id")
      .eq("project_id", owner.project.id).eq("character_id", characterId).eq("user_id", owner.user.id).maybeSingle();
    if (conversation.error) throw conversation.error;
    if (!conversation.data) return Response.json({ error: "Request not found." }, { status: 404 });
    const result = await admin.from("character_chat_turns")
      .select("id, status, user_text, reply, story_revision, created_at, accepted_at, initiated_by_character, read_at")
      .eq("id", requestId).eq("conversation_id", conversation.data.id).eq("user_id", owner.user.id).maybeSingle();
    if (result.error) throw result.error;
    if (!result.data) return Response.json({ error: "Request not found." }, { status: 404 });
    const headers = { "Cache-Control": "private, no-store" };
    if (result.data.status === "accepted") return Response.json({ status: "accepted", turn: result.data }, { headers });
    if (result.data.status === "failed") return Response.json({ status: "failed" }, { headers });
    const usage = await admin.from("character_chat_usage").select("active_request, lease_until").eq("user_id", owner.user.id).maybeSingle();
    if (usage.error) throw usage.error;
    const pending = usage.data?.active_request === requestId && Date.parse(usage.data.lease_until ?? "") > Date.now();
    // Neither pending nor failed requests expose a draft or any manuscript data.
    return Response.json({ status: pending ? "pending" : "expired" }, { headers });
  } catch (error) { return characterServiceError(error, "request_recovery"); }
}

const errors: Record<string, { status: number; message: string }> = {
  not_found: { status: 404, message: "Character not found." },
  request_conflict: { status: 409, message: "This send was already used for a different message. Refresh and try again." },
  busy: { status: 409, message: "Another character reply is still being prepared. Please wait a moment." },
  trial_exhausted: { status: 403, message: "Your introductory conversations are complete. Subscribe to continue. Your conversations will stay here." },
  story_changed: { status: 409, message: "Your story changed while the reply was being prepared. Send again to use the latest version; your allowance has not been used." },
  lease_expired: { status: 409, message: "This reply took too long. Please try again; your allowance has not been used." },
};

function rejected(code: string) {
  const error = errors[code] ?? { status: 503, message: "Could not prepare a character reply. Please try again." };
  return Response.json({ error: error.message, code }, { status: error.status });
}

interface FailureContext { userId?: string; requestId?: string; startedAt: number }

async function replyError(error: unknown, stage: string, context: FailureContext) {
  if (context.userId) {
    // Only technical metadata leaves this route, never manuscript, message, or provider bodies.
    try {
      await captureServerEvent(context.userId, "character_chat_failed", {
        feature: "character_chat", stage, request_id: context.requestId,
        elapsed_ms: Math.round(performance.now() - context.startedAt), ...characterFailureDetails(error),
      });
    } catch { /* Diagnostics must never replace the original error or block lease cleanup. */ }
  }
  if (error instanceof Error && error.message === "Character preparation timed out") {
    console.warn("[character-chat] deadline reached", { stage, request_id: context.requestId });
    return Response.json({ error: "This conversation took too long to prepare. Please send again; your allowance has not been used.", code: "preparation_timeout", request_id: context.requestId }, { status: 504 });
  }
  const safeMessages = ["Write some story prose", "This manuscript is larger", "There is not enough supported", "The reply could not be verified", "Character memory could not be refreshed completely"];
  if (error instanceof Error && safeMessages.some((prefix) => error.message.startsWith(prefix))) {
    return Response.json({ error: error.message }, { status: 422 });
  }
  return characterServiceError(error, stage, context.requestId);
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ characterId: string }> }) {
  let reservation: { userId: string; requestId: string; token: string } | undefined;
  const admin = createServiceClient();
  let streaming = false;
  let stage = "validation";
  const failureContext: FailureContext = { startedAt: performance.now() };
  const release = async () => {
    const held = reservation;
    reservation = undefined;
    if (!held) return;
    try {
      const result = await admin.rpc("abort_character_turn", { p_user_id: held.userId, p_request_id: held.requestId, p_lease_token: held.token });
      if (result.error) console.error("[character-chat] lease cleanup failed");
    } catch { console.error("[character-chat] lease cleanup failed"); }
  };
  try {
    const { characterId } = await params;
    if (Number(request.headers.get("content-length")) > 20000) return Response.json({ error: "Message too long." }, { status: 413 });
    let body: Record<string, unknown>;
    try { body = await request.json(); } catch { return Response.json({ error: "Invalid message." }, { status: 400 }); }
    if (!body || typeof body !== "object" || !characterUUID(characterId) || !characterUUID(body.requestId) || typeof body.projectId !== "string" ||
      typeof body.message !== "string" || !body.message.trim() || body.message.trim().length > 4000) {
      return Response.json({ error: "Send a message of up to 4,000 characters." }, { status: 400 });
    }
    const { projectId, requestId } = body;
    failureContext.requestId = requestId;
    const message = body.message.trim();
    const owner = await characterOwner(projectId);
    if (owner.error) return owner.error;
    failureContext.userId = owner.user.id;
    const trialLimit = characterTrialLimit(process.env.CHARACTER_CHAT_TRIAL_LIMIT);
    stage = "reservation";
    const begun = await admin.rpc("begin_character_turn", {
      p_user_id: owner.user.id, p_project_id: projectId, p_character_id: characterId,
      p_request_id: requestId, p_message: message, p_trial_limit: trialLimit,
    });
    if (begun.error) throw begun.error;
    if (!begun.data) throw new Error("No reservation");
    if (begun.data.error) return rejected(begun.data.error);
    if (begun.data.cached) return Response.json({ turn: begun.data.turn, cached: true });
    reservation = { userId: owner.user.id, requestId, token: begun.data.lease_token };
    const conversationId: string = begun.data.conversation_id;
    const execute = async () => {
      try {
        stage = "story_load";
        const [snapshotResult, entityResult, stateResult, recentResult, recalledResult, reportsResult] = await Promise.all([
          admin.rpc("character_story_snapshot", { p_project_id: projectId, p_user_id: owner.user.id }),
          owner.db.from("entities").select("name").eq("id", characterId).eq("project_id", projectId).eq("type", "character").single(),
          admin.from("character_chat_states").select("story_revision, packet").eq("conversation_id", conversationId).maybeSingle(),
          admin.from("character_chat_turns").select("id, user_text, reply, story_revision, created_at, initiated_by_character")
            .eq("conversation_id", conversationId).eq("status", "accepted").order("created_at", { ascending: false }).limit(24),
          admin.rpc("search_character_relationship", { p_user_id: owner.user.id, p_conversation_id: conversationId, p_query: message }),
          admin.from("character_chat_reports").select("turn_id").eq("user_id", owner.user.id),
        ]);
        for (const result of [snapshotResult, entityResult, stateResult, recentResult, recalledResult, reportsResult]) if (result.error) throw result.error;
        if (!snapshotResult.data || !entityResult.data) throw new Error("Story unavailable");
        const snapshot = snapshotResult.data as CharacterSnapshot;
        const previousPacket = characterPacketForRefresh(stateResult.data?.packet);
        const previous = previousPacket && stateResult.data?.story_revision === -1
          ? { ...previousPacket, facts: [] } : previousPacket;
        const reported = new Set((reportsResult.data ?? []).map((report) => report.turn_id));
        const history = [...new Map<string, CharacterTurn>([...(recentResult.data ?? []), ...(recalledResult.data ?? [])]
          .filter((turn: CharacterTurn) => !reported.has(turn.id)).map((turn: CharacterTurn) => [turn.id, turn])).values()]
          .sort((a, b) => a.created_at.localeCompare(b.created_at));

        const controller = new AbortController();
        let preparationMs = 0;
        let replyMs = 0;
        const reusable = previous && isCharacterPacket(stateResult.data?.packet) && previous.name === entityResult.data.name && stateResult.data!.story_revision >= 0 &&
          (stateResult.data!.story_revision === snapshot.revision || previous.source_digest === characterStoryFingerprint(snapshot));
        const work = async () => {
          stage = "memory_prepare";
          const preparationStart = performance.now();
          const packet = reusable ? previous : await prepareCharacterPacket(entityResult.data.name, snapshot, previous, controller.signal);
          preparationMs = performance.now() - preparationStart;
          stage = "reply_generation";
          const replyStart = performance.now();
          const reply = await generateCharacterReply(packet, history, message, controller.signal);
          replyMs = performance.now() - replyStart;
          return { packet, reply };
        };
        let timer: ReturnType<typeof setTimeout> | undefined;
        const { packet, reply } = await Promise.race([
          work(),
          new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("Character preparation timed out")); }, 150000); }),
        ]).finally(() => { if (timer) clearTimeout(timer); });
        stage = "reply_commit";
        const finished = await admin.rpc("finish_character_turn", {
          p_user_id: owner.user.id, p_request_id: requestId, p_lease_token: begun.data.lease_token,
          p_revision: snapshot.revision, p_reply: reply, p_packet: packet, p_trial_limit: trialLimit,
        });
        if (finished.error) throw finished.error;
        if (finished.data?.error) return rejected(finished.data.error);
        if (!finished.data?.turn) throw new Error("Could not save reply");
        reservation = undefined;
        return Response.json({ turn: finished.data.turn, access: characterAccess(finished.data.paid, finished.data.trial_used, trialLimit) }, {
          headers: { "Server-Timing": `character_prepare;dur=${preparationMs.toFixed(0)}, character_reply;dur=${replyMs.toFixed(0)}` },
        });
      } catch (error) { return await replyError(error, stage, failureContext); }
      finally { await release(); }
    };
    if (request.headers.get("accept")?.includes("text/event-stream")) {
      const operation = execute();
      // Keep the reserved operation alive even if its HTTP/2 stream disconnects.
      // Recovery GETs can then retrieve the one committed reply by request ID.
      after(operation);
      streaming = true;
      return characterEventResponse(() => operation);
    }
    return await execute();
  } catch (error) { return await replyError(error, stage, failureContext); }
  finally { if (!streaming) await release(); }
}
