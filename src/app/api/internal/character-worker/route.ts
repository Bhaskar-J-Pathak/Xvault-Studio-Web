import { after } from "next/server";
import { isCharacterWorkerAuthorized, runCharacterWorker } from "@/lib/character-worker";
import { CHARACTER_CHAT_ENABLED, characterChatDisabledResponse } from "@/lib/character-chat-feature";
export const maxDuration = 180;
export async function POST(request: Request) {
  if (!CHARACTER_CHAT_ENABLED) return characterChatDisabledResponse();
  if (!isCharacterWorkerAuthorized(request.headers.get("authorization"))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  after(async () => { try { await runCharacterWorker(); } catch { console.error("[character-worker] recovery run failed"); } });
  return Response.json({ accepted: true }, { status: 202, headers: { "Cache-Control": "no-store" } });
}
