import { NextRequest } from "next/server";
import { characterOwner, loadCharacterAccess, characterServiceError } from "@/lib/character-chat-server";

export async function GET(request: NextRequest) {
  try {
    const projectId = request.nextUrl.searchParams.get("projectId") ?? "";
    const owner = await characterOwner(projectId);
    if (owner.error) return owner.error;
    const [entities, conversations, access] = await Promise.all([
      owner.db.from("entities").select("id, name").eq("project_id", projectId).eq("type", "character").order("name"),
      owner.db.from("character_conversations").select("id, character_id, updated_at").eq("project_id", projectId).eq("user_id", owner.user.id),
      loadCharacterAccess(owner.user.id),
    ]);
    if (entities.error || conversations.error) throw new Error("Characters unavailable");
    return Response.json({ characters: entities.data ?? [], conversations: conversations.data ?? [], access }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return characterServiceError(error); }
}
