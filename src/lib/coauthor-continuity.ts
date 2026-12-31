/**
 * Co-author continuity memory — server-side only.
 *
 * Continuity problems found during extraction (the co-author's narrative notes, e.g.
 * blocking, awareness or timeline breaks) are saved as issues the co-author remembers.
 * They are not written into the chat right away. A "check-in" turns the issues that have
 * not been raised yet into ONE natural chat message. The issue is then linked to that
 * message.
 *
 * World Board inconsistency flags (eye colour changed, etc.) are deliberately NOT part
 * of this. They keep their own separate review card in the editor.
 *
 * Conversation rules:
 * - One message at a time. If the co-author's last proactive message has no reply from
 *   the writer yet, it stays quiet. It never stacks up messages.
 * - The link to the message uses ON DELETE SET NULL. If the writer deletes the message
 *   or clears the chat, the issue counts as not raised again, and the next check-in
 *   brings it back. An issue stops coming back only when it is fixed in the text, marked
 *   handled, or replaced by a fresh re-extraction.
 *
 * Every function here fails soft. If migration 0046 has not been applied yet, the
 * helpers log a warning and do nothing, so the editor keeps working.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { geminiGenerate, COAUTHOR_MODEL } from "./ai";
import { lexicalToText } from "./chunking";
import { validateContinuityCandidates } from "./continuity-validation";

const CHECKIN_COOLDOWN_MS = 3 * 60 * 1000; // never post two continuity check-ins within 3 minutes
const MAX_ISSUES_CONSIDERED = 8;
const MAX_ISSUES_PER_MESSAGE = 1;
const MAX_CHAPTERS_IN_CONTEXT = 8;
const MAX_CHAPTER_CHARS = 60_000;

export const CONTINUITY_MESSAGE_TYPE = "continuity";
export const CONTINUITY_RESOLVED_MESSAGE_TYPE = "continuity_resolved";

/** Messages the co-author sends on its own, without being asked. */
const PROACTIVE_MESSAGE_TYPES = new Set([
  "observation",
  "nudge",
  CONTINUITY_MESSAGE_TYPE,
  CONTINUITY_RESOLVED_MESSAGE_TYPE,
]);

/**
 * True when the most recent chat message is something the co-author said on its own
 * and the writer has not answered yet. A normal reply to the writer does not count.
 */
export async function hasUnansweredProactiveMessage(
  supabase: SupabaseClient,
  projectId: string,
): Promise<boolean> {
  const { data: last } = await supabase
    .from("coauthor_messages")
    .select("role, message_type")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return Boolean(last && last.role === "assistant" && PROACTIVE_MESSAGE_TYPES.has(last.message_type));
}

/**
 * Posts a message the co-author sends on its own, but only if the writer is not still
 * owed a reply. Uses the atomic database function from migration 0047, so two requests
 * finishing at the same moment cannot both post. Returns null when it stayed quiet.
 */
export async function postProactiveMessage(
  supabase: SupabaseClient,
  projectId: string,
  content: string,
  messageType: string,
): Promise<{ id: string; created_at: string } | null> {
  const { data, error } = await supabase.rpc("post_coauthor_proactive_message", {
    p_project_id: projectId,
    p_content: content,
    p_message_type: messageType,
  });
  if (!error) {
    const row = Array.isArray(data) ? data[0] : data;
    return row?.id ? { id: row.id, created_at: row.created_at } : null;
  }

  // Migration 0047 not applied yet: best-effort check, then insert.
  console.warn("[coauthor-continuity] Atomic post unavailable, using fallback:", error.message);
  if (await hasUnansweredProactiveMessage(supabase, projectId)) return null;
  const { data: inserted, error: insertError } = await supabase
    .from("coauthor_messages")
    .insert({ project_id: projectId, role: "assistant", content, message_type: messageType })
    .select("id, created_at")
    .single();
  if (insertError || !inserted) {
    console.error("[coauthor-continuity] Could not save proactive message:", insertError?.message);
    return null;
  }
  return inserted;
}

// ── Recording issues (called by extraction routes) ────────────────────────────

export async function recordContinuityNote(
  supabase: SupabaseClient,
  projectId: string,
  chapterId: string | null,
  content: string | null | undefined,
): Promise<void> {
  const text = content?.trim();
  if (!text) return;
  const { data: existing, error: lookupError } = await supabase
    .from("coauthor_continuity_notes")
    .select("content")
    .eq("project_id", projectId)
    .eq("content", text.slice(0, 4000))
    .in("status", ["open", "dismissed", "resolved"])
    .limit(1);
  if (lookupError) {
    console.warn("[coauthor-continuity] Could not check note memory:", lookupError.message);
    return;
  }
  if (existing?.length) return;
  const { error } = await supabase.from("coauthor_continuity_notes").insert({
    project_id: projectId,
    chapter_id: chapterId,
    content: text.slice(0, 4000),
  });
  if (error) console.warn("[coauthor-continuity] Could not record note:", error.message);
}

/**
 * A full re-extraction of a chapter replaces the earlier analysis. Open notes for that
 * chapter are marked superseded so stale or duplicate notes are not raised again.
 */
export async function supersedeChapterNotes(
  supabase: SupabaseClient,
  projectId: string,
  chapterId: string,
): Promise<void> {
  const { error } = await supabase
    .from("coauthor_continuity_notes")
    .update({ status: "superseded", updated_at: new Date().toISOString() })
    .eq("project_id", projectId)
    .eq("chapter_id", chapterId)
    .eq("status", "open");
  if (error) console.warn("[coauthor-continuity] Could not supersede notes:", error.message);
}

// ── Check-in ──────────────────────────────────────────────────────────────────

interface NoteRow {
  id: string;
  chapter_id: string | null;
  content: string;
}

export interface ContinuityCheckInResult {
  id: string;
  content: string;
  messageType: typeof CONTINUITY_MESSAGE_TYPE;
  created_at: string;
}

export async function runContinuityCheckIn(
  supabase: SupabaseClient,
  projectId: string,
  coauthorName: string,
  coauthorPersonality: string | null,
): Promise<ContinuityCheckInResult | null> {
  // 1. Wait for the writer. Never send a second message on top of an unanswered one.
  if (await hasUnansweredProactiveMessage(supabase, projectId)) return null;

  // 2. Cooldown, so check-ins never arrive as a burst.
  const since = new Date(Date.now() - CHECKIN_COOLDOWN_MS).toISOString();
  const { data: recent } = await supabase
    .from("coauthor_messages")
    .select("id")
    .eq("project_id", projectId)
    .eq("message_type", CONTINUITY_MESSAGE_TYPE)
    .gt("created_at", since)
    .limit(1)
    .maybeSingle();
  if (recent) return null;

  // 3. Load issues that are still open and not currently visible in the chat.
  const { data: noteData, error: notesError } = await supabase
    .from("coauthor_continuity_notes")
    .select("id, chapter_id, content")
    .eq("project_id", projectId)
    .eq("status", "open")
    .is("surfaced_message_id", null)
    .order("created_at", { ascending: true })
    .limit(MAX_ISSUES_CONSIDERED);
  if (notesError) {
    console.warn("[coauthor-continuity] Notes unavailable:", notesError.message);
    return null;
  }
  const notes = (noteData ?? []) as NoteRow[];
  if (notes.length === 0) return null;

  // Include chapters cited by a note and adjacent scenes, not only the chapter
  // where the problem was detected. Cross-chapter claims need both sides.
  const { data: chapterIndex, error: chapterIndexError } = await supabase
    .from("chapters").select("id, title, position").eq("project_id", projectId)
    .order("position", { ascending: true });
  if (chapterIndexError) return null;
  const index = chapterIndex ?? [];
  const requestedIds = new Set(
    notes.map(n => n.chapter_id).filter((id): id is string => Boolean(id)),
  );
  for (const note of notes) {
    for (const match of note.content.matchAll(/\b(?:chapters?|ch\.?)\s*(\d+)(?:\s*(?:and|&|,|to|[-–])\s*(\d+))?/gi)) {
      for (const number of [match[1], match[2]].filter(Boolean)) {
        const chapter = index.find(c => c.position === Number(number) - 1);
        if (chapter) requestedIds.add(chapter.id);
      }
    }
    for (const chapter of index) {
      if (chapter.title?.trim().length >= 4 &&
          note.content.toLowerCase().includes(chapter.title.toLowerCase())) requestedIds.add(chapter.id);
    }
  }
  // Cited evidence takes precedence over neighboring context.
  const primaryIds = [...requestedIds];
  for (const id of primaryIds) {
    const chapter = index.find(c => c.id === id);
    if (!chapter) continue;
    for (const neighbor of index.filter(c => Math.abs(c.position - chapter.position) === 1)) {
      requestedIds.add(neighbor.id);
    }
  }
  const chapterIds = [...requestedIds].slice(0, MAX_CHAPTERS_IN_CONTEXT);
  const { data: chapters, error: chaptersError } = chapterIds.length
    ? await supabase.from("chapters").select("id, title, position, content")
        .eq("project_id", projectId).in("id", chapterIds)
    : { data: [], error: null };
  if (chaptersError) return null;

  const chapterLabel = new Map<string, string>();
  const chapterBlocks = (chapters ?? [])
    .slice()
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((c) => {
      const label = `Chapter ${(c.position ?? 0) + 1}${c.title ? ` "${c.title}"` : ""}`;
      chapterLabel.set(c.id, label);
      return `=== ${label} (CURRENT TEXT) ===\n${lexicalToText(c.content).slice(0, MAX_CHAPTER_CHARS)}`;
    })
    .join("\n\n");

  const noteKeys = new Map<string, string>(); // key -> note id
  const reviewableNotes = notes.filter(n => n.chapter_id && chapterLabel.has(n.chapter_id));
  if (reviewableNotes.length === 0) return null;
  const issueLines = reviewableNotes.map((n, i) => {
    const key = `N${i + 1}`;
    if (n.chapter_id && chapterLabel.has(n.chapter_id)) noteKeys.set(key, n.id);
    const where = n.chapter_id ? chapterLabel.get(n.chapter_id) ?? "an earlier chapter" : "the manuscript";
    return `[${key}] (${where}) ${n.content}`;
  });

  // Issues already raised in a message that is still in the chat. Extraction can record
  // the same problem more than once; those copies must not become a new message.
  const { data: raisedData, error: raisedError } = await supabase
    .from("coauthor_continuity_notes")
    .select("id, content, surfaced_message_id, updated_at")
    .eq("project_id", projectId)
    .eq("status", "open")
    .not("surfaced_message_id", "is", null)
    .order("updated_at", { ascending: false })
    .limit(MAX_ISSUES_CONSIDERED);
  if (raisedError) return null;
  const raised = (raisedData ?? []) as Array<{ id: string; content: string; surfaced_message_id: string }>;
  const latestRaisedMessageId = raised[0]?.surfaced_message_id ?? null;
  const personality = coauthorPersonality?.trim()
    || "Warm, honest, and sharp. Supportive but real.";

  const { data: handled, error: handledError } = await supabase
    .from("coauthor_continuity_notes")
    .select("id, content")
    .eq("project_id", projectId)
    .in("status", ["dismissed", "resolved"])
    .order("updated_at", { ascending: false })
    .limit(100);
  if (handledError) return null;

  // Adjudicate before the conversational model sees any candidate. Message-writing
  // instructions cannot override a rejected, duplicate, or unsupported finding.
  const verdicts = await validateContinuityCandidates(
    reviewableNotes.map(n => ({ id: n.id, content: n.content })),
    chapterBlocks,
    [
      ...(handled ?? []).map(n => ({ id: n.id, content: n.content, status: "handled" as const })),
      ...raised.map(n => ({ id: n.id, content: n.content, status: "raised" as const })),
    ],
  );
  const validIds = new Set(verdicts.filter(v => v.verdict === "valid").map(v => v.id));
  const retireIds = verdicts.filter(v => v.verdict === "reject" ||
    (v.verdict === "duplicate" && (handled ?? []).some(n => n.id === v.duplicateId))).map(v => v.id);
  if (retireIds.length) {
    await supabase.from("coauthor_continuity_notes")
      .update({ status: "dismissed", updated_at: new Date().toISOString() })
      .eq("project_id", projectId).in("id", retireIds).eq("status", "open");
  }
  // Link copies to the particular message that raised their underlying issue.
  for (const verdict of verdicts.filter(v => v.verdict === "duplicate")) {
    const original = raised.find(n => n.id === verdict.duplicateId);
    if (!original) continue;
    await supabase.from("coauthor_continuity_notes")
      .update({ surfaced_message_id: original.surfaced_message_id, updated_at: new Date().toISOString() })
      .eq("project_id", projectId).eq("id", verdict.id).is("surfaced_message_id", null);
  }
  for (const [key, id] of noteKeys) {
    if (!validIds.has(id)) noteKeys.delete(key);
  }
  const validatedIssueLines = issueLines.filter((_, i) => noteKeys.has(`N${i + 1}`));
  if (!validatedIssueLines.length) return null;

  // The second pass writes a message about approved evidence only. It does not
  // run another stricter audit that could silently discard useful findings.
  const evidenceLines = [...noteKeys].map(([key, id]) => {
    const verdict = verdicts.find(v => v.id === id);
    const note = reviewableNotes.find(n => n.id === id);
    return `[${key}] ${note?.content}\nVerified evidence: ${JSON.stringify(verdict?.evidence ?? [])}`;
  });
  const prompt = `These narrative continuity findings have already passed evidence validation
and comparison with previously handled issues:
${evidenceLines.join("\n\n")}

Choose the single most important finding. Write a concise, natural co-author message
identifying its two conflicting moments and asking ONE question about whether it is intentional.
Use only the verified finding and its evidence. Do not add another issue, demand explanations
for normal developments, offer pacing advice, or turn it into a factual-attribute review.
Respect chronology: a knowledge or causal contradiction need not occur at the same instant.
Use 2 to 3 sentences, no bullets, headings, greeting or em-dashes.
Return JSON only: {"mention":["the selected N key"],"message":"your message"}`;

  const systemPrompt = `Your name is ${coauthorName}. You are the writer's co-author, reading along beside them.
Your personality: ${personality}
Never use em-dashes (—).`;

  let parsed: { fixed?: unknown; already_raised?: unknown; mention?: unknown; same_as_mentioned?: unknown; message?: unknown };
  try {
    const raw = await geminiGenerate(prompt, systemPrompt, 1200, true, COAUTHOR_MODEL);
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch (err) {
    console.error("[coauthor-continuity] Check-in generation failed:", err);
    return null;
  }

  const keyList = (value: unknown) =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

  // 5. Retire notes the writer already fixed.
  const fixedNoteIds = keyList(parsed.fixed)
    .map((k) => noteKeys.get(k))
    .filter((id): id is string => Boolean(id));
  if (fixedNoteIds.length) {
    await supabase
      .from("coauthor_continuity_notes")
      .update({ status: "resolved", updated_at: new Date().toISOString() })
      .in("id", fixedNoteIds);
  }

  const toNoteIds = (value: unknown) =>
    keyList(value)
      .map((k) => noteKeys.get(k))
      .filter((id): id is string => Boolean(id) && !fixedNoteIds.includes(id!));

  // Copies of issues that are already in the chat join that message silently. If the
  // writer deletes that message, they come back together with it.
  const alreadyRaisedIds = toNoteIds(parsed.already_raised);
  if (alreadyRaisedIds.length && latestRaisedMessageId) {
    await supabase
      .from("coauthor_continuity_notes")
      .update({ surfaced_message_id: latestRaisedMessageId, updated_at: new Date().toISOString() })
      .in("id", alreadyRaisedIds)
      .is("surfaced_message_id", null);
  }

  const mentionNoteIds = toNoteIds(keyList(parsed.mention).slice(0, MAX_ISSUES_PER_MESSAGE))
    .filter((id) => !alreadyRaisedIds.includes(id));
  const duplicateNoteIds = toNoteIds(parsed.same_as_mentioned)
    .filter((id) => !alreadyRaisedIds.includes(id) && !mentionNoteIds.includes(id));
  const message = typeof parsed.message === "string" ? parsed.message.trim().replace(/\s*—\s*/g, ", ") : "";

  if (!message || mentionNoteIds.length === 0) return null;

  // 6. Post atomically: stays quiet if the writer is still owed a reply, even when
  //    another request posted while the model was thinking.
  const inserted = await postProactiveMessage(supabase, projectId, message, CONTINUITY_MESSAGE_TYPE);
  if (!inserted) return null;

  const { data: claimed } = await supabase
    .from("coauthor_continuity_notes")
    .update({ surfaced_message_id: inserted.id, updated_at: new Date().toISOString() })
    .in("id", [...mentionNoteIds, ...duplicateNoteIds])
    .is("surfaced_message_id", null)
    .select("id");

  if (!claimed?.length) {
    await supabase.from("coauthor_messages").delete().eq("id", inserted.id);
    return null;
  }

  return {
    id: inserted.id,
    content: message,
    messageType: CONTINUITY_MESSAGE_TYPE,
    created_at: inserted.created_at,
  };
}

// ── Resolve (writer says "handled") ───────────────────────────────────────────

export async function resolveContinuityMessage(
  supabase: SupabaseClient,
  projectId: string,
  messageId: string,
): Promise<void> {
  const { error: noteError } = await supabase
    .from("coauthor_continuity_notes")
    .update({ status: "dismissed", updated_at: new Date().toISOString() })
    .eq("project_id", projectId)
    .eq("surfaced_message_id", messageId)
    .eq("status", "open");
  if (noteError) console.warn("[coauthor-continuity] Could not dismiss notes:", noteError.message);

  // Keep the message in the chat, but remember that it was handled (hides the button).
  await supabase
    .from("coauthor_messages")
    .update({ message_type: CONTINUITY_RESOLVED_MESSAGE_TYPE })
    .eq("project_id", projectId)
    .eq("id", messageId)
    .eq("message_type", CONTINUITY_MESSAGE_TYPE);
}
