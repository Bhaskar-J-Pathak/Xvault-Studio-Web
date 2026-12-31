/**
 * POST /api/feedback
 *
 * Collects structured user feedback.
 * Works for both authenticated and unauthenticated users.
 *
 * Body: {
 *   mood: "good" | "meh" | "bad"
 *   loved?:    string   — what they loved
 *   broke?:    string   — what broke / frustrated them
 *   bugs?:     string   — specific bugs
 *   wishlist?: string   — feature ideas
 *   page?:     string
 * }
 */

import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { createServerSupabaseClient, createServiceClient } from "@/lib/auth";
import { sendFeedbackNotification } from "@/lib/email";

const MAX_FIELD = 2000;

function truncate(s: string | undefined): string | undefined {
  if (!s) return undefined;
  return s.trim().slice(0, MAX_FIELD) || undefined;
}

export async function POST(request: NextRequest) {
  let body: {
    mood:      string;
    loved?:    string;
    broke?:    string;
    bugs?:     string;
    wishlist?: string;
    page?:     string;
    kind?:     "general" | "founder_help" | "expectation";
    message?:  string;
    expectation?: string;
  };
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > 20000) return Response.json({ error: "Feedback is too large" }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body) ||
    ["mood", "page", "kind", "loved", "broke", "bugs", "wishlist", "message", "expectation"]
      .some(key => { const value = (body as Record<string, unknown>)[key]; return value !== undefined && typeof value !== "string"; })) {
    return Response.json({ error: "Invalid feedback fields" }, { status: 400 });
  }
  const { mood, page } = body;
  const kind = body.kind ?? "general";

  if (!mood || !["good", "meh", "bad"].includes(mood)) {
    return Response.json({ error: "Invalid mood" }, { status: 400 });
  }
  if (page && page.length > 500) {
    return Response.json({ error: "Invalid page" }, { status: 400 });
  }

  const loved    = truncate(body.loved);
  const broke    = truncate(body.broke);
  const bugs     = truncate(body.bugs);
  const wishlist = truncate(body.wishlist);

  const message = truncate(body.message);
  const expectation = truncate(body.expectation);
  const isContextual = kind === "founder_help" || kind === "expectation";

  if (isContextual ? !message : (!loved || !broke || !bugs || !wishlist)) {
    return Response.json({ error: isContextual ? "Please include a message" : "All four feedback fields are required" }, { status: 400 });
  }

  // Serialize structured fields into the text column for storage
  const parts = [
    isContextual && `[Type]\n${kind}`,
    expectation && `[Expectation]\n${expectation}`,
    message && `[Message]\n${message}`,
    loved    && `[What I loved]\n${loved}`,
    broke    && `[What broke]\n${broke}`,
    bugs     && `[Bugs]\n${bugs}`,
    wishlist && `[Wishlist]\n${wishlist}`,
  ].filter(Boolean);
  const text = parts.length > 0 ? parts.join("\n\n") : null;

  // Try to get the authenticated user
  let userId: string | null = null;
  try {
    const supabase = await createServerSupabaseClient();
    const { data: { user } } = await supabase.auth.getUser();
    userId = user?.id ?? null;
  } catch {
    // Anonymous feedback is fine
  }

  const serviceClient = createServiceClient();

  // Vercel supplies this header; never trust a caller-provided forwarding chain.
  // Other hosts share an anonymous bucket unless they supply a trusted adapter.
  const address = process.env.VERCEL ? request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() : null;
  const actorHash = createHmac("sha256", process.env.SUPABASE_SERVICE_ROLE_KEY!)
    .update(userId ? `feedback:user:${userId}` : `feedback:anonymous:${address || "unknown"}`).digest("hex");
  const { data: admission, error } = await serviceClient.rpc("submit_feedback", {
    p_actor_hash: actorHash, p_user_id: userId, p_mood: mood,
    p_text: text, p_page: page || null,
  });

  if (error) {
    console.error("[feedback] Insert failed:", error.message);
    return Response.json({ error: "Failed to save feedback" }, { status: 500 });
  }

  if (!admission?.allowed) return Response.json({ error: "Too many feedback submissions" }, { status: 429 });

  // Email notification only when there's at least one answered question
  if (loved || broke || bugs || wishlist || message) {
    let userEmail: string | null = null;
    if (userId) {
      const { data: profile } = await serviceClient
        .from("profiles")
        .select("email")
        .eq("id", userId)
        .single();
      userEmail = profile?.email ?? null;
    }

    sendFeedbackNotification({
      kind,
      mood,
      message,
      expectation,
      loved,
      broke,
      bugs,
      wishlist,
      page:      page ?? null,
      userEmail,
    }).catch((e) => console.error("[feedback] Email notification failed:", e));
  }

  return Response.json({ ok: true });
}
