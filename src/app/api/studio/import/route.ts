/**
 * POST /api/studio/import
 * Parses an uploaded .txt or .docx file and returns detected chapters as a preview.
 * Does NOT save anything to the database.
 *
 * Body: FormData — field "file" (.txt or .docx)
 * Returns: { title: string; chapters: { title: string; wordCount: number }[] }
 */

import { NextRequest } from "next/server";
import { createServerSupabaseClient } from "@/lib/auth";
export { textToLexical } from "@/lib/text-to-lexical";

import { detectChapters } from "@/lib/manuscript-import";

// ── Parse .docx via HTML (handles Heading 1/2 as chapter breaks) ──────────────

async function parseDocx(buffer: Buffer): Promise<string> {
  // Dynamic import to keep bundle size manageable
  const mammoth = (await import("mammoth")).default;

  // Use HTML conversion so we can detect headings
  const { value: html } = await mammoth.convertToHtml({ buffer });

  // Split on <h1> and <h2> tags — use them as chapter headings
  // Then strip all remaining HTML tags from body text
  const normalized = html
    // Replace block-level elements with newlines
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/h[1-6]>/gi, "\n")
    .replace(/<h[1-6][^>]*>/gi, "\n__HEADING__")
    .replace(/<br\s*\/?>/gi, "\n")
    // Strip remaining tags
    .replace(/<[^>]+>/g, "")
    // Decode basic HTML entities
    .replace(/&amp;/g,  "&")
    .replace(/&lt;/g,   "<")
    .replace(/&gt;/g,   ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g,  "'")
    .replace(/&nbsp;/g, " ")
    .trim();

  // Re-assemble: convert __HEADING__ markers back to chapter-detectable lines
  return normalized.replace(/__HEADING__/g, "");
}

// ── Route handler ─────────────────────────────────────────────────────────────

export async function POST(request: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json({ error: "Invalid form data" }, { status: 400 });
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return Response.json({ error: "No file provided" }, { status: 400 });
  }

  const ext = file.name.split(".").pop()?.toLowerCase();
  if (!ext || !["txt", "docx"].includes(ext)) {
    return Response.json({ error: "Only .txt and .docx files are supported" }, { status: 400 });
  }

  // Size guard: 10 MB max
  if (file.size > 10 * 1024 * 1024) {
    return Response.json({ error: "File too large (max 10 MB)" }, { status: 400 });
  }

  let plainText: string;

  try {
    if (ext === "txt") {
      plainText = await file.text();
    } else {
      const buffer = Buffer.from(await file.arrayBuffer());
      plainText = await parseDocx(buffer);
    }
  } catch (err) {
    console.error("Import parse error:", err);
    return Response.json({ error: "Failed to read file. Make sure it is a valid .txt or .docx." }, { status: 422 });
  }

  const chapters = detectChapters(plainText);

  if (chapters.length === 0) {
    return Response.json({ error: "The file appears to be empty." }, { status: 422 });
  }

  // Derive a suggested project title from filename (strip extension)
  const suggestedTitle = file.name
    .replace(/\.[^.]+$/, "")
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim() || "Imported Manuscript";

  return Response.json({
    suggestedTitle,
    chapters: chapters.map((c) => ({ title: c.title, words: c.words, body: c.body })),
  });
}
