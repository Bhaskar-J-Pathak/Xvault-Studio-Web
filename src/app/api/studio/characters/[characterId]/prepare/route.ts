import { after, type NextRequest } from "next/server";
import { createServiceClient } from "@/lib/auth";
import { characterOwner, characterUUID, characterServiceError } from "@/lib/character-chat-server";
import { characterQueueTrialLimit, runCharacterWorker } from "@/lib/character-worker";
export const maxDuration = 180;
export async function POST(request: NextRequest, { params }: { params: Promise<{ characterId: string }> }) {
  try {
    const { characterId } = await params;
    const body = await request.json().catch(() => null);
    if (!characterUUID(characterId) || !body || typeof body.projectId !== "string") return Response.json({ error: "Invalid request." }, { status: 400 });
    const owner = await characterOwner(body.projectId);
    if (owner.error) return owner.error;
    const queued = await createServiceClient().rpc("queue_character_memory", { p_user_id: owner.user.id, p_project_id: body.projectId, p_character_id: characterId, p_trial_limit: characterQueueTrialLimit() });
    if (queued.error) throw new Error("Character preparation admission failed");
    if (queued.data?.error) return Response.json({ skipped: true }, { headers: { "Cache-Control": "no-store" } });
    const id = queued.data.id;
    after(async () => { try { await runCharacterWorker(id); } catch { console.error("[character-worker] preparation kick failed"); } });
    return Response.json({ status: queued.data.status }, { status: 202, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return characterServiceError(error, "memory_schedule"); }
}
