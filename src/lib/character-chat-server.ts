import { createServerSupabaseClient, createServiceClient } from "./auth";
import { characterAccess, characterTrialLimit, hasCharacterSubscription } from "./character-chat";
import { characterFailureDetails } from "./character-chat-diagnostics";
import { CHARACTER_CHAT_ENABLED, characterChatDisabledResponse } from "./character-chat-feature";

export const characterUUID = (value: unknown): value is string => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export async function characterOwner(projectId: string) {
  if (!CHARACTER_CHAT_ENABLED) return { error: characterChatDisabledResponse() };
  if (!characterUUID(projectId)) return { error: Response.json({ error: "Project not found." }, { status: 404 }) };
  const db = await createServerSupabaseClient();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return { error: Response.json({ error: "Sign in to talk to your characters." }, { status: 401 }) };
  const { data: project, error } = await db.from("projects").select("id").eq("id", projectId).eq("user_id", user.id).maybeSingle();
  if (error) throw new Error("Could not load project");
  if (!project) return { error: Response.json({ error: "Project not found." }, { status: 404 }) };
  return { db, user, project };
}

export async function loadCharacterAccess(userId: string) {
  const admin = createServiceClient();
  const [profileResult, usageResult] = await Promise.all([
    admin.from("profiles").select("plan, is_lifetime, subscription_status").eq("id", userId).single(),
    admin.from("character_chat_usage").select("trial_used").eq("user_id", userId).maybeSingle(),
  ]);
  if (profileResult.error || usageResult.error) throw new Error("Character conversations are not ready. Apply the character-conversations database migration.");
  return characterAccess(hasCharacterSubscription(profileResult.data), usageResult.data?.trial_used ?? 0,
    characterTrialLimit(process.env.CHARACTER_CHAT_TRIAL_LIMIT));
}

export function characterServiceError(error: unknown, stage = "request", requestId?: string) {
  // Do not include provider bodies, manuscripts, or credentials in logs or responses.
  console.error("[character-chat] request failed", { stage, ...characterFailureDetails(error), ...(requestId ? { request_id: requestId } : {}) });
  return Response.json({ error: "Character conversations are temporarily unavailable. Please try again.", code: "character_unavailable", ...(requestId ? { request_id: requestId } : {}) }, { status: 503 });
}
