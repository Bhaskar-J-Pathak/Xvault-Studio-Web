import { withAiRequest } from "@/lib/ai-request";
/**
 * POST /api/ai/coauthor/observe
 *
 * Proactive observation. Called after the writer pauses (15s after a 150+ word burst).
 * Alex checks the recent text for continuity issues and decides whether to say something — or stay quiet.
 * Returns { observation: string | null, messageType: string | null }
 *
 * Body: { projectId, chapterId, recentText, wordCountDelta }
 */

import { NextRequest } from "next/server";
import { createServerSupabaseClient } from "@/lib/auth";
import { geminiGenerate, ANALYSIS_MODEL } from "@/lib/ai";
import { assembleCoauthorContext } from "@/lib/coauthor-context";
import { recordContinuityNote, runContinuityCheckIn } from "@/lib/coauthor-continuity";

async function handlePOST(request: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

  let body: {
    projectId: string;
    chapterId?: string;
    recentText: string;
    wordCountDelta?: number;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { projectId, recentText, wordCountDelta = 0 } = body;
  if (!projectId || !recentText?.trim()) {
    return Response.json({ observation: null, messageType: null });
  }

  // Verify ownership + fetch co-author
  const [{ data: project }, { data: coauthor }] = await Promise.all([
    supabase
      .from("projects")
      .select("id")
      .eq("id", projectId)
      .eq("user_id", user.id)
      .single(),
    supabase
      .from("coauthors")
      .select("name, personality")
      .eq("project_id", projectId)
      .maybeSingle(),
  ]);
  if (!project) return Response.json({ observation: null, messageType: null });

  // Continuity issues come first. If the co-author knows about issues it has not raised
  // yet, or raised in a message that was later deleted, it brings them up now. It has
  // its own cooldown and does not wait for the writer to reply first.
  if (coauthor) {
    const checkIn = await runContinuityCheckIn(
      supabase,
      projectId,
      coauthor.name ?? "Alex",
      coauthor.personality ?? null,
    ).catch((err) => {
      console.error("[coauthor/observe] Continuity check-in failed:", err);
      return null;
    });
    if (checkIn) {
      return Response.json({
        observation: checkIn.content,
        messageType: checkIn.messageType,
        id: checkIn.id,
        created_at: checkIn.created_at,
      });
    }
  }

  // Block if the last message in the conversation is already from the assistant.
  // The co-author should not pile on until the user has said something back.
  const { data: lastMsg } = await supabase
    .from("coauthor_messages")
    .select("role")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (lastMsg?.role === "assistant") {
    return Response.json({ observation: null, messageType: null });
  }

  // Server-side cooldown: refuse if an observation/nudge was saved in the last 30 minutes.
  // Celebrations are intentionally excluded — we no longer send them proactively.
  const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const { data: recentObs } = await supabase
    .from("coauthor_messages")
    .select("created_at")
    .eq("project_id", projectId)
    .eq("role", "assistant")
    .in("message_type", ["observation", "nudge"])
    .gt("created_at", thirtyMinutesAgo)
    .limit(1)
    .maybeSingle();

  if (recentObs) {
    return Response.json({ observation: null, messageType: null });
  }

  const coauthorName = coauthor?.name ?? "Alex";
  const coauthorPersonality = coauthor?.personality ?? null;

  // Intentionally no credit deduction here.
  // Proactive observations are passive — the user never triggered this action.
  // Charging for uninvited AI commentary would be bad UX. The 30-minute server-side
  // cooldown (enforced above) caps maximum monthly exposure to an acceptable cost.

  const { systemPrompt } = await assembleCoauthorContext(
    supabase,
    projectId,
    coauthorName,
    coauthorPersonality,
    recentText
  );

  const observePrompt = `The writer just paused after writing approximately ${wordCountDelta} new words.
Read the recent text carefully.

Your job is to stay quiet unless there is a specific story problem that needs flagging.

Check ONLY concrete narrative continuity: incompatible blocking, location, awareness or event ordering supported by two explicit textual moments. Physical and factual attribute conflicts belong exclusively to the inconsistency cards; do not mention them here.
New abilities, learning, growth, reveals, changing relationships, implied transitions and newly introduced information are not errors. Never infer inability from absence of an ability in earlier chapters. Do not assume compressed profiles are timeless facts or that missing context proves a contradiction.
Do not flag temperament, forgiveness, banter, pacing preferences or a plot thread merely because it remains unresolved.
If either side of a supposed conflict or the relevant chronology is unavailable, output QUIET.

Do NOT:
- Compliment the writing or tell the writer what you liked
- Ask general questions about what happens next
- Comment unless there is a real, specific issue

If there is no concrete craft problem — output only the word: QUIET
QUIET is almost always the right answer.

If there IS a specific problem, describe the exact conflicting details and where each was established, then ask briefly whether the change is intentional. Keep it to 1-2 sentences. No preamble.`;

  let raw: string;
  try {
    raw = await geminiGenerate(
      observePrompt,
      systemPrompt,
      200,
      false,
      ANALYSIS_MODEL
    );
  } catch (err) {
    console.error("[coauthor/observe] AI failed:", err);
    return Response.json({ observation: null, messageType: null });
  }

  raw = raw.trim();

  // If Alex decides to stay quiet — only match exact "QUIET" response
  if (!raw || raw.toUpperCase() === "QUIET") {
    return Response.json({ observation: null, messageType: null });
  }

  // Use the same evidence review and handled-issue memory as extracted notes.
  await recordContinuityNote(supabase, projectId, body.chapterId ?? null, raw);
  const checked = await runContinuityCheckIn(
    supabase, projectId, coauthorName, coauthorPersonality,
  );
  if (!checked) return Response.json({ observation: null, messageType: null });
  return Response.json({
    observation: checked.content, messageType: checked.messageType,
    id: checked.id, created_at: checked.created_at,
  });
}

export const POST = withAiRequest(handlePOST);
