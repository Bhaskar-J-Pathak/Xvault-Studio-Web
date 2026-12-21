import { after, type NextRequest } from "next/server";
import { createServiceClient } from "@/lib/auth";
import { characterOwner, characterServiceError } from "@/lib/character-chat-server";
import { characterQueueTrialLimit, runCharacterWorker } from "@/lib/character-worker";

export const maxDuration = 180;

/** Best-effort save nudge; durable dirty markers and cron also work offline. */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const owner = await characterOwner(body?.projectId ?? "");
    if (owner.error) return owner.error;
    const db = createServiceClient();
    const conversations = await db.from("character_conversations").select("character_id")
      .eq("user_id", owner.user.id).eq("project_id", owner.project.id);
    if (conversations.error) throw new Error("Character sync lookup failed");
    let pending = false;
    for (const conversation of conversations.data ?? []) {
      const queued = await db.rpc("queue_character_memory", {
        p_user_id: owner.user.id, p_project_id: owner.project.id,
        p_character_id: conversation.character_id, p_trial_limit: characterQueueTrialLimit(),
      });
      if (queued.error) throw new Error("Character sync admission failed");
      if (!queued.data?.error && ["queued", "running"].includes(queued.data?.status)) pending = true;
    }
    if (pending) after(async () => {
      try { await runCharacterWorker(); } catch { console.error("[character-worker] save kick failed"); }
    });
    return Response.json({ status: pending ? "pending" : "ready" }, { status: 202, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return characterServiceError(error, "save_memory_schedule"); }
}
