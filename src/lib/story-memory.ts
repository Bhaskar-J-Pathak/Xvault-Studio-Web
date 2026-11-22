import type { SupabaseClient } from "@supabase/supabase-js";
import { geminiEmbed } from "./ai";

interface StoryMemoryRow {
  chapter_title: string;
  chapter_position: number;
  content: string;
  similarity: number;
}

interface CacheEntry { expiresAt: number; value: string }

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 100;
const memoryCache = new Map<string, CacheEntry>();

function compactQuery(query: string): string {
  const text = query.replace(/\s+/g, " ").trim();
  return text.length <= 1800 ? text : text.slice(0, 1000) + "\n" + text.slice(-799);
}

function setCached(key: string, value: string) {
  if (memoryCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (oldest) memoryCache.delete(oldest);
  }
  memoryCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
}

/** One bounded Supabase lookup. Retrieval failure never blocks writing. */
export async function retrieveStoryMemory(
  supabase: SupabaseClient,
  projectId: string,
  query: string,
  excludeChapterId?: string,
  beforeChapterPosition?: number,
): Promise<string> {
  const compact = compactQuery(query);
  if (compact.length < 24) return "";

  const key = `${projectId}:${excludeChapterId ?? "all"}:${beforeChapterPosition ?? "any"}:${compact.toLowerCase()}`;
  // Prose must see edits to preceding chapters immediately; cache only conversation retrieval.
  const cached = beforeChapterPosition === undefined ? memoryCache.get(key) : undefined;
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  if (cached) memoryCache.delete(key);

  try {
    const embedding = await geminiEmbed(compact);
    const params = {
      p_project_id: projectId,
      p_embedding: `[${embedding.join(",")}]`,
      p_limit: 8,
      p_exclude_chapter_id: excludeChapterId ?? null,
    };
    let { data, error } = beforeChapterPosition === undefined
      ? await supabase.rpc("search_story_memory", params)
      : await supabase.rpc("search_story_memory_before", { ...params, p_before_position: beforeChapterPosition });
    // Existing deployments remain usable while the chronological RPC is rolled out.
    // The application filter below still prevents future evidence from leaking.
    if (error && beforeChapterPosition !== undefined) {
      ({ data, error } = await supabase.rpc("search_story_memory", params));
    }
    if (error) {
      console.warn("[story-memory] Retrieval unavailable:", error.message);
      return "";
    }

    const rows = ((data ?? []) as StoryMemoryRow[])
      .filter((row) => row.similarity >= 0.35 && (beforeChapterPosition === undefined || row.chapter_position < beforeChapterPosition))
      .slice(0, 6);
    const value = rows.map((row) => {
      const passage = row.content.trim().slice(0, 1600);
      return `Chapter ${row.chapter_position + 1}, "${row.chapter_title}" (relevance ${row.similarity.toFixed(2)}):\n${passage}`;
    }).join("\n\n");

    if (beforeChapterPosition === undefined) setCached(key, value);
    return value;
  } catch (error) {
    console.warn("[story-memory] Retrieval failed:", error);
    return "";
  }
}
