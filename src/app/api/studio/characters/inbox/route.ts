import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/auth";
import { characterOwner, characterServiceError } from "@/lib/character-chat-server";

export async function GET(request: NextRequest) {
  try {
    const owner = await characterOwner(request.nextUrl.searchParams.get("projectId") ?? "");
    if (owner.error) return owner.error;
    const admin = createServiceClient();
    const result = await admin.from("character_chat_turns")
      .select("id, conversation_id, created_at").eq("user_id", owner.user.id)
      .eq("initiated_by_character", true).eq("status", "accepted").is("read_at", null).order("created_at", { ascending: false }).limit(50);
    if (result.error) throw result.error;
    if (!result.data?.length) return Response.json({ unread: [] }, { headers: { "Cache-Control": "private, no-store" } });
    const conversations = await admin.from("character_conversations").select("id, project_id, character_id")
      .eq("user_id", owner.user.id).in("id", result.data.map((turn) => turn.conversation_id));
    if (conversations.error) throw conversations.error;
    const unread = result.data.flatMap((turn) => {
      const conversation = conversations.data?.find((item) => item.id === turn.conversation_id);
      return conversation ? [{ id: turn.id, projectId: conversation.project_id, characterId: conversation.character_id }] : [];
    });
    return Response.json({ unread }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return characterServiceError(error); }
}
