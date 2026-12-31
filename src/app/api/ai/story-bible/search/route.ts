import { withAiRequest } from "@/lib/ai-request";
/**
 * POST /api/ai/story-bible/search
 *
 * Semantic search over story_chunks for a project using pgvector cosine similarity.
 * Returns the top N chunks most relevant to the query, excluding the current chapter.
 * Used by the Story Bible panel in the editor and by the co-author for context.
 *
 * Body: { projectId, query, excludeChapterId?, limit? }
 */

import { NextRequest } from "next/server";
import { createServerSupabaseClient } from "@/lib/auth";
import { geminiEmbed } from "@/lib/ai";

async function handlePOST(request: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

  let body: {
    projectId: string;
    query: string;
    excludeChapterId?: string;
    limit?: number;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { projectId, query, excludeChapterId, limit = 4 } = body;
  if (typeof projectId !== "string" || typeof query !== "string" || !projectId || !query.trim()) {
    return Response.json({ error: "Missing fields" }, { status: 400 });
  }

  // Reject unowned projects before incurring an embedding-provider charge.
  const { data: project, error: projectError } = await supabase.from("projects")
    .select("id").eq("id", projectId).eq("user_id", user.id).maybeSingle();
  if (projectError) return Response.json({ error: "Could not verify project" }, { status: 500 });
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });
  const resultLimit = typeof limit === "number" && Number.isFinite(limit)
    ? Math.min(8, Math.max(1, Math.trunc(limit))) : 4;

  // Embed the query (cap at 1000 chars to control cost)
  let queryEmbedding: number[];
  try {
    queryEmbedding = await geminiEmbed(query.trim().slice(0, 1000));
  } catch (err) {
    console.error("[story-bible/search] Embed failed:", err);
    return Response.json({ error: "Embed failed" }, { status: 502 });
  }

  // pgvector similarity search via Supabase RPC
  const { data: chunks, error: rpcError } = await supabase.rpc(
    "search_story_memory",
    {
      p_project_id:         projectId,
      p_embedding:          `[${queryEmbedding.join(",")}]`,
      p_limit:              resultLimit,
      p_exclude_chapter_id: excludeChapterId ?? null,
    }
  );

  if (rpcError) {
    console.error("[story-bible/search] RPC error:", rpcError);
    return Response.json({ error: "Search failed" }, { status: 500 });
  }

  if (!chunks?.length) {
    return Response.json({ ok: true, results: [] });
  }

  const results = chunks.map((c: {
    id: string;
    chapter_id: string;
    chapter_title: string;
    chapter_position: number;
    content: string;
    chunk_index: number;
    similarity: number;
  }) => ({
    id:              c.id,
    content:         c.content,
    chapterId:       c.chapter_id,
    chapterTitle:    c.chapter_title ?? "Chapter",
    chapterPosition: (c.chapter_position ?? 0) + 1,
    similarity:      Math.round(c.similarity * 100) / 100,
  }));

  return Response.json({ ok: true, results });
}

export const POST = withAiRequest(handlePOST);
