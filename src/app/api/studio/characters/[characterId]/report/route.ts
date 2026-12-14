import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/auth";
import { characterOwner, characterUUID, characterServiceError } from "@/lib/character-chat-server";

export async function POST(request: NextRequest, { params }: { params: Promise<{ characterId: string }> }) {
  try {
    const { characterId } = await params;
    let body: Record<string, unknown>;
    try { body = await request.json(); } catch { return Response.json({ error: "Invalid report." }, { status: 400 }); }
    if (!body || typeof body !== "object" || typeof body.projectId !== "string" || !characterUUID(body.turnId) || !characterUUID(characterId) ||
      typeof body.reason !== "string" || !["knowledge", "memory", "personality", "revision"].includes(body.reason)) {
      return Response.json({ error: "Invalid report." }, { status: 400 });
    }
    const owner = await characterOwner(body.projectId);
    if (owner.error) return owner.error;
    const admin = createServiceClient();
    const saved = await admin.rpc("report_character_turn", {
      p_user_id: owner.user.id, p_project_id: owner.project.id,
      p_character_id: characterId, p_turn_id: body.turnId, p_reason: body.reason,
    });
    if (saved.error) throw saved.error;
    if (!saved.data) return Response.json({ error: "Reply not found." }, { status: 404 });
    return Response.json({ ok: true });
  } catch (error) { return characterServiceError(error); }
}
