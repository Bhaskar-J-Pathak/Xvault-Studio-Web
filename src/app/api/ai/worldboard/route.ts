import { withAiRequest } from "@/lib/ai-request";
/**
 * POST /api/ai/worldboard
 *
 * Runs a delta extraction pass over new manuscript text.
 * Populates entities, relationships, plot threads, and flags inconsistencies.
 *
 * Cost: 4 credits per extraction pass. Uses the configured World Board model.
 */

import { NextRequest } from "next/server";
import { validateExtractionInconsistencies } from "@/lib/inconsistency-validation";
import { createServerSupabaseClient, createServiceClient } from "@/lib/auth";
import { geminiGenerate, WORLDBOARD_LIVE_MODEL } from "@/lib/ai";
import {
  buildEntitySummary,
  buildExtractionPrompt,
  parseExtractionResponse,
  mergeExtractionIntoGraph,
  hasWorldBoardChanges,
  type WorldBoardMergeResult,
} from "@/lib/extraction";
import { checkRateLimit, commitRateLimit, recordCreditFailure } from "@/lib/rate-limit";
import { recordContinuityNote } from "@/lib/coauthor-continuity";
import { CREDITS } from "@/lib/supabase";

async function handlePOST(request: NextRequest) {
  // ── Auth ────────────────────────────────────────────────────────────────────
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

  // ── Parse body ──────────────────────────────────────────────────────────────
  let body: {
    projectId:     string;
    chapterId:     string;
    deltaText:     string;
    chapterNumber: number;
  };

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { projectId, chapterId, deltaText, chapterNumber } = body;

  if (!projectId || !chapterId || !deltaText?.trim()) {
    return Response.json({ error: "Missing required fields" }, { status: 400 });
  }

  // ── Verify project ownership ────────────────────────────────────────────────
  const { data: project } = await supabase
    .from("projects")
    .select("id")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .single();

  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  let rateLimitResult: { block: Response | null; remaining: number };
  try {
    rateLimitResult = await checkRateLimit(user.id, createServiceClient(), CREDITS.worldboardPerChunk, projectId, "worldboard_extraction");
  } catch (err) {
    console.error("[worldboard] Rate limit check failed:", err);
    return Response.json({ error: "Service temporarily unavailable" }, { status: 503 });
  }
  const { block, remaining } = rateLimitResult;
  if (block) return block;

  // ── Fetch existing knowledge graph (compact context) ───────────────────────
  const [{ data: existingEntities }, { data: openThreads }] = await Promise.all([
    supabase
      .from("entities")
      .select("id, name, type, attributes")
      .eq("project_id", projectId),
    supabase
      .from("plot_threads")
      .select("id, description, status, last_seen_chapter_number")
      .eq("project_id", projectId)
      .neq("status", "resolved"),
  ]);

  // ── Build prompt (compact summary + delta text) ────────────────────────────
  const summary = buildEntitySummary(existingEntities ?? [], openThreads ?? [], [], "", deltaText);
  const prompt  = buildExtractionPrompt(deltaText, summary);

  // ── Run structured extraction ─────────────────────────────────────────────
  let rawResponse: string;
  try {
    rawResponse = await geminiGenerate(
      prompt,
      "You are a JSON extraction API for fiction manuscript analysis. Output valid JSON only.",
      8192,
      true,
      WORLDBOARD_LIVE_MODEL
    );
  } catch (err) {
    await recordCreditFailure(user.id, "worldboard_extraction", CREDITS.worldboardPerChunk, "ai_generation", err);
    console.error("[worldboard] AI extraction failed:", err);
    return Response.json({ error: "AI extraction failed" }, { status: 502 });
  }


  // ── Parse ───────────────────────────────────────────────────────────────────
  const extracted = parseExtractionResponse(rawResponse);
  if (!extracted) {
    await recordCreditFailure(user.id, "worldboard_extraction", CREDITS.worldboardPerChunk, "validation", undefined, "invalid_response");
    console.error("[worldboard] Parse failed. Raw:", rawResponse.slice(0, 300));
    return Response.json({ error: "Failed to parse extraction result" }, { status: 500 });
  }

  await validateExtractionInconsistencies(supabase, projectId, chapterId, extracted, deltaText);

  // ── Merge into graph ────────────────────────────────────────────────────────
  let mergeResult: WorldBoardMergeResult;
  try {
    mergeResult = await mergeExtractionIntoGraph(
      projectId,
      chapterId,
      chapterNumber,
      extracted,
      existingEntities ?? [],
      supabase,
      openThreads ?? []
    );
  } catch (err) {
    await recordCreditFailure(user.id, "worldboard_extraction", CREDITS.worldboardPerChunk, "persistence", err);
    console.error("[worldboard] Failed to save extraction:", err);
    return Response.json({ error: "Could not save extracted World Board data" }, { status: 500 });
  }

  // Remember any continuity critique. The co-author panel raises it after this
  // request finishes (one check-in message, never one message per chunk).
  if (extracted.coauthor_continuity_note) {
    await recordContinuityNote(supabase, projectId, chapterId, extracted.coauthor_continuity_note);
  }

  // Record only meaningful changes. Re-reading an unchanged fact does not create noise.
  let updateId: string | null = null;
  if (hasWorldBoardChanges(mergeResult.changes)) {
    const { data: update, error: updateError } = await supabase
      .from("worldboard_updates")
      .insert({
        project_id: projectId,
        chapter_id: chapterId,
        chapter_number: chapterNumber,
        changes: mergeResult.changes,
      })
      .select("id")
      .single();
    if (updateError) {
      console.warn("[worldboard] Could not save update history:", updateError.message);
    } else {
      updateId = update.id;
    }
  }

  // ── Update chapter extraction watermark ────────────────────────────────────
  const currentWordCount = deltaText.trim().split(/\s+/).length;
  const { error: watermarkError } = await supabase.rpc("advance_chapter_extraction", {
    p_chapter_id: chapterId,
    p_word_delta: currentWordCount,
  });
  if (watermarkError) {
    await recordCreditFailure(user.id, "worldboard_extraction", CREDITS.worldboardPerChunk, "persistence", watermarkError);
    console.error("[worldboard] Could not update extraction watermark:", watermarkError);
    return Response.json({ error: "Extraction completed but could not be finalized. Please retry." }, { status: 500 });
  }

  await commitRateLimit(user.id, createServiceClient(), CREDITS.worldboardPerChunk, projectId, "worldboard_extraction");
  return Response.json({
    ok:                true,
    updateId,
    changes:            mergeResult.changes,
    entitiesProcessed:  mergeResult.changes.addedEntities.length + mergeResult.changes.updatedEntities.length,
    relationshipsAdded: mergeResult.changes.addedRelationships.length,
    threadsTracked:     mergeResult.changes.addedThreads.length + mergeResult.changes.updatedThreads.length,
    inconsistencies:    mergeResult.inconsistencies.length,
    flagged:             mergeResult.inconsistencies,
    remaining,
  });
}

export const POST = withAiRequest(handlePOST);
