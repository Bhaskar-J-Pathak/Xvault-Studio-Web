// Temporarily disabled while provider-spend controls are implemented.
// Supabase migration 0054 independently blocks generation for older clients.
export const CHARACTER_CHAT_ENABLED: boolean = false;

export function characterChatDisabledResponse() {
  return Response.json(
    { code: "feature_disabled", error: "Character conversations are temporarily unavailable." },
    { status: 503, headers: { "Cache-Control": "private, no-store" } },
  );
}
