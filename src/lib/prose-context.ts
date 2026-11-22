import type { SupabaseClient } from "@supabase/supabase-js";
import { lexicalToText } from "./chunking";
import { retrieveStoryMemory } from "./story-memory";
import { CHARACTER_CONFLICT_RULES } from "./character-conflict";

interface Entity {
  id: string;
  name: string;
  type: string;
  attributes: Record<string, unknown> | null;
  first_seen_chapter_id?: string | null;
}
interface Chapter {
  id: string;
  title: string;
  position: number;
  summary?: string | null;
}
const STOP = new Set("about after again also before being chapter continue could every first from have into just more only prose scene should some story than that their them then there these they this through what when where which while with would write".split(" "));
const words = (text: string) => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter(w => !STOP.has(w));
const clean = (text: string, limit: number) => text.trim().slice(0, limit);
function containsName(text: string, name: string): boolean {
  const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Boolean(escaped) && new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu").test(text);
}
export function activeSceneText(beforeCursor: string): string {
  return beforeCursor.split(/\n\s*(?:\*{3,}|#{3,}|~{3,})\s*\n/g).at(-1) ?? beforeCursor;
}
export function selectSceneEntities(entities: Entity[], focus: string, beforeCursor: string): Entity[] {
  const firstCounts = new Map<string, number>();
  for (const entity of entities) {
    const first = entity.name.split(/\s+/)[0].toLowerCase();
    firstCounts.set(first, (firstCounts.get(first) ?? 0) + 1);
  }
  const mention = (entity: Entity, text: string) => {
    const aliases = typeof entity.attributes?.aliases === "string" ? entity.attributes.aliases.split(/[,;|]/) : [];
    const first = entity.name.split(/\s+/)[0];
    return [entity.name, ...aliases, ...(firstCounts.get(first.toLowerCase()) === 1 ? [first] : [])]
      .some(name => name.trim().length >= 2 && containsName(text, name));
  };
  return entities.map((entity, index) => ({
    entity, index,
    score: (mention(entity, focus) ? 100 : 0) +
      (mention(entity, beforeCursor.slice(-12000)) ? 20 : 0) +
      (mention(entity, activeSceneText(beforeCursor)) ? 5 : 0),
  })).filter(r => r.score > 0).sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 12).map(r => r.entity);
}

/** Relevant verbatim passages from earlier text, never an AI-generated recap. */
export function selectSourceExcerpts(text: string, focus: string, budget = 7000): string {
  const terms = words(focus).slice(0, 80);
  const chunks: string[] = [];
  let chunk = "";
  for (const paragraph of text.split(/\n\s*\n/)) {
    if (chunk.length + paragraph.length > 1800 && chunk) { chunks.push(chunk); chunk = ""; }
    // Bound huge paragraphs as well as normally formatted manuscripts.
    for (let offset = 0; offset < paragraph.length; offset += 1800) {
      const part = paragraph.slice(offset, offset + 1800);
      if (chunk.length + part.length > 2200 && chunk) { chunks.push(chunk); chunk = ""; }
      chunk += (chunk ? "\n\n" : "") + part;
    }
  }
  if (chunk) chunks.push(chunk);
  const tokenSets = chunks.map(content => new Set(words(content)));
  const frequencies = new Map(terms.map(term => [
    term, tokenSets.reduce((count, tokens) => count + (tokens.has(term) ? 1 : 0), 0),
  ]));
  const ranked = chunks.map((content, index) => ({
    content, index,
    // Repeated background vocabulary must not outrank a rare name or plot detail.
    score: terms.reduce((score, term) => score +
      (tokenSets[index].has(term) ? 1 / (1 + (frequencies.get(term) ?? 0)) : 0), 0),
  })).filter(c => c.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
  const selected: typeof ranked = [];
  let remaining = budget;
  for (const item of ranked) {
    if (remaining < 200) break;
    selected.push({ ...item, content: item.content.slice(0, remaining) });
    remaining -= item.content.length;
  }
  return selected.sort((a, b) => a.index - b.index).map(c => c.content).join("\n[omitted intervening text]\n");
}

export async function assembleProseContext(
  supabase: SupabaseClient, projectId: string, coauthorName: string,
  beforeCursor: string, chapterId: string | undefined, query: string,
): Promise<{ systemPrompt: string; coauthorName: string }> {
  const [projectResult, bibleResult, entityResult, chapterResult] = await Promise.all([
    supabase.from("projects").select("title, genre").eq("id", projectId).single(),
    supabase.from("story_bibles").select("project_intent, style_notes").eq("project_id", projectId).maybeSingle(),
    supabase.from("entities").select("id, name, type, attributes, first_seen_chapter_id").eq("project_id", projectId).order("name"),
    chapterId ? supabase.from("chapters").select("id, title, position").eq("id", chapterId).eq("project_id", projectId).single()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (projectResult.error || bibleResult.error || entityResult.error || chapterResult.error || (chapterId && !chapterResult.data)) {
    throw new Error("Could not load generation context");
  }
  const project = projectResult.data, bible = bibleResult.data, chapter = chapterResult.data;
  const focus = [query.slice(0, 2000), beforeCursor.slice(-5000)].join("\n");
  const [timelineResult, memory] = await Promise.all([
    chapter ? supabase.from("chapters").select("id, title, position, summary").eq("project_id", projectId)
      .lt("position", chapter.position).order("position", { ascending: true })
      : Promise.resolve({ data: [] as Chapter[], error: null }),
    chapter && query ? retrieveStoryMemory(supabase, projectId, query, chapterId, chapter.position) : Promise.resolve(""),
  ]);
  if (timelineResult.error) throw new Error("Could not load manuscript timeline");
  const past = (timelineResult.data ?? []) as Chapter[];
  const entities = (entityResult.data ?? []) as Entity[];
  const relevant = selectSceneEntities(entities, focus, beforeCursor);
  const sourceFocus = [query.slice(0, 1600), relevant.map(e => e.name).join(" "), beforeCursor.slice(-2000)].join("\n");
  const profileKeys = ["personality", "motivations", "dialogue_style", "beliefs", "boundaries", "hair_color", "eye_color", "distinctive_features"];
  const profiles = relevant.filter(e => e.type === "character").map(e => {
    const attrs = e.attributes ?? {};
    return `${e.name}: ${profileKeys.filter(key => typeof attrs[key] === "string")
      .map(key => `${key}: ${clean(String(attrs[key]), 400)}`).join("; ")}`;
  }).join("\n").slice(0, 12000);
  const world = relevant.filter(e => e.type !== "character").map(e => e.name + " (" + e.type + ")").join("\n").slice(0, 1800);

  // Recent chapters for causal hand-off; relevant older summaries for the wider arc.
  const terms = new Set(words(sourceFocus));
  const ranked = past.map(c => ({ c, score: words(c.title + " " + (c.summary ?? "")).filter(w => terms.has(w)).length }))
    .sort((a, b) => b.score - a.score || b.c.position - a.c.position);
  const sourceIds = new Set(past.slice(-2).map(c => c.id));
  for (const entry of ranked.filter(r => r.score > 0).slice(0, 3)) sourceIds.add(entry.c.id);
  const selectedPast = past.filter(c => sourceIds.has(c.id));
  const { data: sourceChapters, error: sourceError } = sourceIds.size
    ? await supabase.from("chapters").select("id, title, position, content").eq("project_id", projectId).in("id", [...sourceIds])
    : { data: [], error: null };
  if (sourceError) throw new Error("Could not load preceding manuscript passages");
  const sourceBlocks: string[] = [];
  let sourceBudget = 10000;
  for (const c of (sourceChapters ?? []).sort((a, b) => b.position - a.position)) {
    const text = lexicalToText(c.content);
    const isRecent = past.slice(-2).some(p => p.id === c.id);
    const excerpt = isRecent ? text.slice(-Math.min(2400, sourceBudget)) : selectSourceExcerpts(text, sourceFocus, Math.min(2600, sourceBudget));
    if (excerpt && sourceBudget > 0) {
      sourceBlocks.unshift(`Chapter ${c.position + 1}: ${c.title}\n${excerpt}`);
      sourceBudget -= excerpt.length;
    }
  }
  const activeScene = activeSceneText(beforeCursor);
  const sceneOpening = activeScene.length > 12000 ? activeScene.slice(0, 2200) : "";
  const earlierPrefix = beforeCursor.slice(0, Math.max(0, beforeCursor.length - 12000));
  const currentEarlier = selectSourceExcerpts(earlierPrefix, sourceFocus, 8000);
  const summaries = selectedPast.slice(-6).map(c => c.summary
    ? `Chapter ${c.position + 1}: ${c.title}\n${clean(c.summary, 900)}` : "").filter(Boolean).join("\n\n");
  return {
    coauthorName,
    systemPrompt: `You write manuscript-ready prose for "${project?.title ?? "this story"}".
${project?.genre ? "Genre: " + project.genre : ""}
${CHARACTER_CONFLICT_RULES}

CONTEXT AUTHORITY:
The writer's explicit request and live text at the cursor take priority. Verbatim preceding passages establish events; summaries orient you but may be stale. Undated character profiles guide voice, not the timing of abilities, ages, allegiances or relationships. Do not import a later character arc into this scene.
The current position is ${chapter ? "Chapter " + (chapter.position + 1) : "unknown; no cross-chapter events have been assumed"}. Retrieved evidence is from strictly preceding chapters. Earlier current-chapter excerpts are before the cursor. Omitted gaps are not scene transitions.
Use the live local scene to determine who is present, who knows what, what each person wants, and unresolved tension. Background people are not automatically in the room. Never replay earlier excerpts or use the whole novel's ending as current state.

WRITER'S INTENT:
${clean(bible?.project_intent ?? "", 4000)}
STYLE & VOICE:
${clean(bible?.style_notes ?? "", 6000)}

SCENE-RELEVANT CHARACTER PROFILES (undated voice guidance; live prose overrides):
${profiles || "No profiles matched the active scene."}
${world ? "MENTIONED WORLD ELEMENTS:\n" + world : ""}

PRIOR CHAPTER ORIENTATION (not future events):
${summaries || "No prior summaries selected."}

RELEVANT PRIOR MANUSCRIPT EVIDENCE:
${memory || "No indexed passages available; use source excerpts below."}

PRECEDING SOURCE EXCERPTS (background, not the insertion point):
${sourceBlocks.join("\n\n") || "No preceding source excerpts available."}

ACTIVE SCENE OPENING (before the cursor; preserve its unresolved motives and emotional stakes):
${sceneOpening || "The scene opening is included in the live local text."}

EARLIER IN THIS CHAPTER (verbatim, before the cursor):
${currentEarlier || "No additional earlier passages selected."}

LIVE TEXT IMMEDIATELY BEFORE THE CURSOR (the insertion point is at its end):
${beforeCursor.slice(-12000)}
---
Preserve POV, tense, knowledge, abilities, physical constraints, character voice, motives and relationship state at THIS point. Follow text after the cursor only as a boundary to connect to, never as events already experienced. Continue from the cursor without recaps.`,
  };
}
