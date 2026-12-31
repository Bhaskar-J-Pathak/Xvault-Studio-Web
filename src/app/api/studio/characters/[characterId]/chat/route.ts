import { after, type NextRequest } from "next/server";
import { createServiceClient } from "@/lib/auth";
import { characterOwner, characterUUID, characterServiceError } from "@/lib/character-chat-server";
import { captureServerEvent } from "@/lib/posthog-server";
import { characterFailureDetails } from "@/lib/character-chat-diagnostics";
import { characterQueueTrialLimit, runCharacterWorker } from "@/lib/character-worker";
export const maxDuration = 180;
const headers = { "Cache-Control": "private, no-store" };
function workIsDue(work: { status: string; next_run_at?: string; lease_until?: string | null } | null) {
  if (!work) return false;
  const due = Date.parse(work.next_run_at ?? "");
  const lease = Date.parse(work.lease_until ?? "");
  return due <= Date.now() && (work.status === "queued" || work.status === "running" && lease <= Date.now());
}
const messages: Record<string, string> = {
  feature_disabled: "Character conversations are temporarily unavailable.",
  not_found: "Character not found.", request_conflict: "This request belongs to a different message. Please refresh.",
  busy: "Your previous character message is still being answered. It will appear here when ready.",
  trial_exhausted: "Your introductory conversations are complete. Subscribe to continue.",
  empty_story: "Write some story prose before starting this conversation.",
  no_personal_history: "There is not enough supported personal history for this character yet. Add them to your story first.",
  story_too_large: "This manuscript is larger than the current character-memory limit. Your story has not been truncated.",
  character_unconscious: "They are unconscious at the current point in your story and cannot reply. Your allowance has not been used.",
};
function queueError(code: string) {
  return Response.json({ code, error: messages[code] ?? "This reply could not be completed. Your allowance has not been used. Please try again." },
    { status: code === "not_found" ? 404 : code === "trial_exhausted" ? 403 : ["busy", "request_conflict", "character_unconscious"].includes(code) ? 409 : 503, headers });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ characterId: string }> }) {
  const requestId = request.nextUrl.searchParams.get("requestId");
  try {
    const { characterId } = await params;
    if (!characterUUID(characterId) || !characterUUID(requestId)) return queueError("not_found");
    const owner = await characterOwner(request.nextUrl.searchParams.get("projectId") ?? "");
    if (owner.error) return owner.error;
    const db = createServiceClient();
    const conversation = await db.from("character_conversations").select("id").eq("user_id", owner.user.id).eq("project_id", owner.project.id).eq("character_id", characterId).maybeSingle();
    if (conversation.error) throw new Error("Character conversation lookup failed");
    if (!conversation.data) return queueError("not_found");
    const turn = await db.from("character_chat_turns").select("id,user_text,reply,story_revision,created_at,accepted_at,initiated_by_character,read_at,status")
      .eq("id", requestId).eq("conversation_id", conversation.data.id).eq("user_id", owner.user.id).maybeSingle();
    if (turn.error) throw new Error("Character request lookup failed");
    if (!turn.data) return queueError("not_found");
    // Admission and commit already enforce allowance. Deliver the accepted
    // reply immediately; the client refreshes the allowance independently.
    if (turn.data.status === "accepted") return Response.json({ status: "accepted", turn: turn.data }, { headers });
    const job = await db.from("character_work").select("status,memory_id,error_code,next_run_at,lease_until").eq("id", requestId).eq("user_id", owner.user.id).eq("project_id", owner.project.id).eq("character_id", characterId).eq("kind", "chat").maybeSingle();
    if (job.error) throw new Error("Character work lookup failed");
    if (!job.data || job.data.status === "failed" || job.data.status === "superseded") return queueError(job.data?.error_code ?? "request_failed");
    const memory = await db.from("character_work").select("status,error_code,next_run_at,lease_until").eq("id", job.data.memory_id).eq("user_id", owner.user.id).eq("character_id", characterId).maybeSingle();
    if (memory.error) throw new Error("Character memory lookup failed");
    if (memory.data?.status === "failed") return queueError(memory.data.error_code ?? "memory_failed");
    // Recover only this already-admitted owner's due work. The fenced database
    // claim prevents duplicate generation if another worker won the race. No
    // new message, allowance reservation, or memory job is created by polling.
    if (workIsDue(memory.data) || memory.data?.status === "ready" && workIsDue(job.data)) {
      after(async () => { try { await runCharacterWorker(requestId!); } catch { console.error("[character-worker] pending request recovery failed"); } });
    }
    return Response.json({ status: "pending", phase: memory.data?.status === "ready" ? "reply" : "memory" }, { headers });
  } catch (error) { return characterServiceError(error, "request_status", requestId ?? undefined); }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ characterId: string }> }) {
  let requestId: string | undefined;
  let userId: string | undefined;
  try {
    const { characterId } = await params;
    if (Number(request.headers.get("content-length")) > 20000) return Response.json({ error: "Message too long." }, { status: 413 });
    const body = await request.json().catch(() => null);
    if (!body || !characterUUID(characterId) || !characterUUID(body.requestId) || typeof body.projectId !== "string" || typeof body.message !== "string" || !body.message.trim() || body.message.trim().length > 4000)
      return Response.json({ error: "Send a message of up to 4,000 characters." }, { status: 400 });
    requestId = body.requestId;
    const owner = await characterOwner(body.projectId);
    if (owner.error) return owner.error;
    userId = owner.user.id;
    const queued = await createServiceClient().rpc("queue_character_message", { p_user_id: owner.user.id, p_project_id: body.projectId, p_character_id: characterId,
      p_request_id: requestId, p_message: body.message.trim(), p_trial_limit: characterQueueTrialLimit() });
    if (queued.error) throw queued.error;
    if (queued.data?.error) return queueError(queued.data.error);
    if (!queued.data?.id) throw new Error("Character request was not saved");
    const id = requestId;
    after(async () => {
      await Promise.allSettled([
        captureServerEvent(owner.user.id, "character_chat_queued", { source: "server", feature: "character_chat", request_id: id, memory_request_id: queued.data.memory_request_id }),
        runCharacterWorker(id),
      ]);
    });
    return Response.json({ status: "pending", phase: "memory", requestId }, { status: 202, headers });
  } catch (error) {
    if (userId) await captureServerEvent(userId, "character_chat_failed", { source: "server", feature: "character_chat", stage: "queue_admission", request_id: requestId, ...characterFailureDetails(error) }).catch(() => {});
    return characterServiceError(error, "queue_admission", requestId);
  }
}
