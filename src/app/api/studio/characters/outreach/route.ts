import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/auth";
import { characterOwner, characterServiceError } from "@/lib/character-chat-server";
import { characterPacketForRefresh, characterTrialLimit, isCharacterPacket, type CharacterTurn } from "@/lib/character-chat";
import { characterStoryFingerprint, generateCharacterInitiative, prepareCharacterPacket, type CharacterSnapshot } from "@/lib/character-chat-ai";

export const maxDuration = 180;

export async function POST(request: NextRequest) {
  const admin = createServiceClient();
  let reservation: { userId: string; requestId: string; token: string } | undefined;
  try {
    if (Number(request.headers.get("content-length")) > 1000) return Response.json({ error: "Invalid request." }, { status: 400 });
    const body = await request.json().catch(() => null);
    if (!body || typeof body.projectId !== "string") return Response.json({ error: "Invalid request." }, { status: 400 });
    const owner = await characterOwner(body.projectId);
    if (owner.error) return owner.error;
    const trialLimit = characterTrialLimit(process.env.CHARACTER_CHAT_TRIAL_LIMIT);
    const begun = await admin.rpc("begin_character_outreach", { p_user_id: owner.user.id, p_project_id: body.projectId, p_trial_limit: trialLimit });
    if (begun.error || !begun.data) throw new Error("Could not reserve character message");
    if (begun.data.skipped) return Response.json({ skipped: true });
    const { request_id: requestId, conversation_id: conversationId, character_id: characterId, lease_token: token } = begun.data;
    reservation = { userId: owner.user.id, requestId, token };
    const [snapshotResult, entityResult, stateResult, recentResult, reportsResult] = await Promise.all([
      admin.rpc("character_story_snapshot", { p_project_id: body.projectId, p_user_id: owner.user.id }),
      owner.db.from("entities").select("name").eq("id", characterId).eq("project_id", body.projectId).eq("type", "character").single(),
      admin.from("character_chat_states").select("story_revision, packet").eq("conversation_id", conversationId).maybeSingle(),
      admin.from("character_chat_turns").select("id, user_text, reply, story_revision, created_at, initiated_by_character")
        .eq("conversation_id", conversationId).eq("status", "accepted").order("created_at", { ascending: false }).limit(24),
      admin.from("character_chat_reports").select("turn_id").eq("user_id", owner.user.id),
    ]);
    for (const result of [snapshotResult, entityResult, stateResult, recentResult, reportsResult]) if (result.error) throw result.error;
    if (!snapshotResult.data || !entityResult.data) throw new Error("Story unavailable");
    const reported = new Set((reportsResult.data ?? []).map((report) => report.turn_id));
    const history: CharacterTurn[] = (recentResult.data ?? []).filter((turn) => !reported.has(turn.id)).reverse();
    const snapshot = snapshotResult.data as CharacterSnapshot;
    const previousPacket = characterPacketForRefresh(stateResult.data?.packet);
    const previous = previousPacket && stateResult.data?.story_revision === -1 ? { ...previousPacket, facts: [] } : previousPacket;
    const reusable = previous && isCharacterPacket(stateResult.data?.packet) && previous.name === entityResult.data.name && stateResult.data!.story_revision >= 0 &&
      (stateResult.data!.story_revision === snapshot.revision || previous.source_digest === characterStoryFingerprint(snapshot));
    // Optional openings use only already-ready memory; they never rebuild the book.
    if (!reusable) return Response.json({ skipped: true });
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = async () => {
      const packet = reusable ? previous : await prepareCharacterPacket(entityResult.data.name, snapshot, previous, controller.signal);
      return { packet, reply: await generateCharacterInitiative(packet, history, controller.signal) };
    };
    const { packet, reply } = await Promise.race([
      work(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("Character preparation timed out")); }, 150000); }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
    const finished = await admin.rpc("finish_character_outreach", {
      p_user_id: owner.user.id, p_request_id: requestId, p_lease_token: token,
      p_revision: snapshot.revision, p_reply: reply, p_packet: packet, p_trial_limit: trialLimit,
    });
    if (finished.error || !finished.data) throw new Error("Could not save character message");
    if (finished.data.skipped) return Response.json({ skipped: true });
    if (!finished.data.turn) throw new Error("No character message saved");
    reservation = undefined;
    return Response.json({ sent: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    // Background failures never inject an application error into a character thread.
    return characterServiceError(error);
  } finally {
    if (reservation) await admin.rpc("abort_character_turn", { p_user_id: reservation.userId, p_request_id: reservation.requestId, p_lease_token: reservation.token });
  }
}
