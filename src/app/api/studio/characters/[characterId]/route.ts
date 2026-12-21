import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/auth";
import { characterOwner, characterUUID, characterServiceError } from "@/lib/character-chat-server";

export async function GET(request: NextRequest, { params }: { params: Promise<{ characterId: string }> }) {
  try {
    const { characterId } = await params;
    const owner = await characterOwner(request.nextUrl.searchParams.get("projectId") ?? "");
    if (owner.error) return owner.error;
    if (!characterUUID(characterId)) return Response.json({ error: "Character not found." }, { status: 404 });
    const { data: character, error } = await owner.db.from("entities").select("id, name").eq("id", characterId).eq("project_id", owner.project.id).eq("type", "character").maybeSingle();
    if (error) throw error;
    if (!character) return Response.json({ error: "Character not found." }, { status: 404 });
    const admin = createServiceClient();
    const conversationResult = await admin.from("character_conversations").select("id, outreach_enabled").eq("project_id", owner.project.id).eq("character_id", characterId).eq("user_id", owner.user.id).maybeSingle();
    if (conversationResult.error) throw conversationResult.error;
    if (!conversationResult.data) return Response.json({ character, turns: [], hasMore: false, outreachEnabled: true });
    let query = admin.from("character_chat_turns").select("id, user_text, reply, story_revision, created_at, accepted_at, initiated_by_character, read_at")
      .eq("conversation_id", conversationResult.data.id).eq("status", "accepted").order("created_at", { ascending: false }).limit(41);
    const before = request.nextUrl.searchParams.get("before");
    if (before) {
      if (Number.isNaN(Date.parse(before))) return Response.json({ error: "Invalid history cursor." }, { status: 400 });
      query = query.lt("created_at", before);
    }
    const result = await query;
    if (result.error) throw result.error;
    const pendingResult = await admin.from("character_work").select("id,payload,status").eq("conversation_id", conversationResult.data.id).eq("user_id", owner.user.id).eq("kind", "chat").in("status", ["queued", "running"]).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (pendingResult.error) throw new Error("Character pending request lookup failed");
    const pending = pendingResult.data ? { id: pendingResult.data.id, message: pendingResult.data.payload.message } : null;
    const turns = (result.data ?? []).slice(0, 40);
    const reports = turns.length ? await admin.from("character_chat_reports").select("turn_id").eq("user_id", owner.user.id).in("turn_id", turns.map((turn) => turn.id)) : { data: [], error: null };
    if (reports.error) throw reports.error;
    const reported = new Set(reports.data?.map((report) => report.turn_id));
    return Response.json({ character, turns: turns.reverse().map((turn) => ({ ...turn, reported: reported.has(turn.id) })), hasMore: (result.data?.length ?? 0) > 40, outreachEnabled: conversationResult.data.outreach_enabled, pending }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return characterServiceError(error); }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ characterId: string }> }) {
  try {
    const { characterId } = await params;
    if (Number(request.headers.get("content-length")) > 5000) return Response.json({ error: "Invalid request." }, { status: 400 });
    const body = await request.json().catch(() => null);
    if (!body || typeof body.projectId !== "string" || !characterUUID(characterId) || !Array.isArray(body.turnIds) || body.turnIds.length > 40 || !body.turnIds.every(characterUUID)) {
      return Response.json({ error: "Invalid messages." }, { status: 400 });
    }
    const owner = await characterOwner(body.projectId);
    if (owner.error) return owner.error;
    const result = await createServiceClient().rpc("read_character_messages", { p_user_id: owner.user.id, p_project_id: body.projectId, p_character_id: characterId, p_turn_ids: body.turnIds });
    if (result.error) throw result.error;
    return Response.json({ ok: true });
  } catch (error) { return characterServiceError(error); }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ characterId: string }> }) {
  try {
    const { characterId } = await params;
    if (Number(request.headers.get("content-length")) > 1000) return Response.json({ error: "Invalid request." }, { status: 400 });
    const body = await request.json().catch(() => null);
    if (!body || typeof body.projectId !== "string" || !characterUUID(characterId) || typeof body.outreachEnabled !== "boolean") {
      return Response.json({ error: "Invalid preference." }, { status: 400 });
    }
    const owner = await characterOwner(body.projectId);
    if (owner.error) return owner.error;
    const result = await createServiceClient().from("character_conversations").update({ outreach_enabled: body.outreachEnabled })
      .eq("user_id", owner.user.id).eq("project_id", body.projectId).eq("character_id", characterId).select("id").maybeSingle();
    if (result.error) throw result.error;
    if (!result.data) return Response.json({ error: "Start a conversation first." }, { status: 404 });
    return Response.json({ outreachEnabled: body.outreachEnabled });
  } catch (error) { return characterServiceError(error); }
}
