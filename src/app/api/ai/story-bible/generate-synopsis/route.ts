import { withAiRequest } from "@/lib/ai-request";
/**
 * POST /api/ai/story-bible/generate-synopsis
 *
 * Generates a 3-5 paragraph story synopsis from chapter summaries + project intent.
 * Stored in story_bibles.synopsis.
 *
 * Body: { projectId, force? }
 */

import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { createServerSupabaseClient, createServiceClient } from "@/lib/auth";
import { geminiGenerate, STORY_BIBLE_MODEL } from "@/lib/ai";
import { checkRateLimit, commitRateLimit, recordCreditFailure } from "@/lib/rate-limit";

async function handlePOST(request: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

  let body: { projectId: string; force?: boolean };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { projectId, force = false } = body;
  if (!projectId) return Response.json({ error: "Missing projectId" }, { status: 400 });

  // Verify ownership
  const { data: project } = await supabase
    .from("projects")
    .select("id, title, genre")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .single();
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  // Fetch existing bible (for intent + existing synopsis)
  const { data: bible } = await supabase
    .from("story_bibles")
    .select("id, project_intent, synopsis, synopsis_source_hash")
    .eq("project_id", projectId)
    .maybeSingle();

  // Fetch chapters with summaries, ordered by position
  const { data: chapters } = await supabase
    .from("chapters")
    .select("id, title, position, summary, word_count")
    .eq("project_id", projectId)
    .order("position");

  const summarised = (chapters ?? []).filter((c) => c.summary?.trim());
  if (!summarised.length) {
    return Response.json(
      { error: "Generate at least one chapter summary first" },
      { status: 400 }
    );
  }

  const sourceHash = createHash("sha256").update(JSON.stringify({
    intent: bible?.project_intent ?? "",
    chapters: summarised.map((chapter) => [chapter.id, chapter.summary]),
  })).digest("hex");
  if (bible?.synopsis && bible.synopsis_source_hash === sourceHash && !force) {
    return Response.json({ ok: true, synopsis: bible.synopsis, skipped: true });
  }

  // Costs 2 credits only when a new synopsis is actually needed.
  const { block } = await checkRateLimit(user.id, createServiceClient(), 2, projectId, "story_synopsis");
  if (block) return block;

  const chapterBlock = summarised
    .map((c) => `Chapter ${c.position + 1} — "${c.title}":\n${c.summary}`)
    .join("\n\n");

  const genreNote = project.genre ? `Genre: ${project.genre}\n` : "";
  const intentNote = bible?.project_intent
    ? `Project Intent: ${bible.project_intent}\n`
    : "";

  const prompt = `Create a Story Bible Synopsis for the following story.

Title: "${project.title}"
${genreNote}${intentNote}
Chapter Summaries:
${chapterBlock}

Write a 3–5 paragraph Synopsis covering the full story arc so far.
Include: the opening situation and protagonist(s), the central conflict and stakes, major plot beats and turning points, key character relationships, and where the story is heading.
Be specific — use character names and concrete events. Present tense. No editorialising.`;

  let synopsis: string;
  try {
    synopsis = await geminiGenerate(
      prompt,
      "You write compelling, specific Story Bible synopses. Output only the synopsis — no preamble or labels.",
      2048,
      false,
      STORY_BIBLE_MODEL
    );
  } catch (err) {
    await recordCreditFailure(user.id, "story_synopsis", 2, "ai_generation", err);
    console.error("[generate-synopsis] AI failed:", err);
    return Response.json({ error: "AI failed" }, { status: 502 });
  }

  synopsis = synopsis.trim();
  if (!synopsis) {
    await recordCreditFailure(user.id, "story_synopsis", 2, "validation", undefined, "empty_response");
    return Response.json({ error: "Empty response" }, { status: 500 });
  }

  // Upsert into story_bibles
  const { error: saveError } = await supabase.from("story_bibles").upsert(
    { project_id: projectId, synopsis, synopsis_source_hash: sourceHash, updated_at: new Date().toISOString() },
    { onConflict: "project_id" }
  );
  if (saveError) {
    await recordCreditFailure(user.id, "story_synopsis", 2, "persistence", saveError);
    console.error("[generate-synopsis] Save failed:", saveError);
    return Response.json({ error: "Synopsis was generated but could not be saved" }, { status: 500 });
  }

  await commitRateLimit(user.id, createServiceClient(), 2, projectId, "story_synopsis");
  return Response.json({ ok: true, synopsis });
}

export const POST = withAiRequest(handlePOST);
