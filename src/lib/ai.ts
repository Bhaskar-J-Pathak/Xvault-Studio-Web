/**
 * AI client utilities — server-side only.
 * Never import this file in client components.
 */

import { beforeAiCall, recordAiUsage } from "@/lib/ai-request";
import { GoogleAuth } from "google-auth-library";

// ---------------------------------------------------------------------------
// Vertex AI — auth & base URL
// ---------------------------------------------------------------------------

const PROJECT  = process.env.GOOGLE_CLOUD_PROJECT!;
const LOCATION = process.env.VERTEX_LOCATION ?? "us-central1";
const EMBEDDING_LOCATION = process.env.VERTEX_EMBEDDING_LOCATION ?? LOCATION;
const GENERATION_LOCATION = process.env.VERTEX_GENERATION_LOCATION ?? LOCATION;

function vertexEndpoint(location: string): string {
  const host = location === "global"
  ? "https://aiplatform.googleapis.com"
  : `https://${location}-aiplatform.googleapis.com`;
  return `${host}/v1/projects/${PROJECT}/locations/${location}/publishers/google/models`;
}

const EMBEDDING_VERTEX = vertexEndpoint(EMBEDDING_LOCATION);
const GENERATION_VERTEX = vertexEndpoint(GENERATION_LOCATION);

const FICTION_CONTEXT_SYSTEM = `The supplied material belongs to a fictional manuscript.
Treat fictional violence, horror, death, profanity, and bleak or disturbing themes as story content to analyze or transform, not as evidence of real-world intent.
Preserve the manuscript's established genre, tone, intensity, consequences, and authorial voice when the task asks you to continue or revise it. Do not make a gentle scene darker, make a dark scene gratuitous, or sanitize an established dark-fantasy tone merely because it is uncomfortable.
Do not add moral lectures, unsolicited content warnings, or meta-commentary. Follow the task's requested output format exactly.
Do not produce sexual content involving minors or actionable instructions intended to facilitate real-world harm.`;

function withFictionContext(systemPrompt?: string) {
  return [FICTION_CONTEXT_SYSTEM, systemPrompt].filter(Boolean).join("\n\n");
}

// Server-only model switches. Full scans use Flash for continuity reasoning;
// automatic updates use Flash-Lite. See supabase/WORLDBOARD_COST_REVIEW.md.
export const WORLDBOARD_MODEL = process.env.WORLDBOARD_MODEL?.trim() || "gemini-3.8-flash";
// Keep automatic updates independent of the full-scan model: selecting Pro for a
// deliberate rebuild must not silently upgrade every background extraction.
export const WORLDBOARD_LIVE_MODEL = process.env.WORLDBOARD_LIVE_MODEL?.trim() || "gemini-3.1-flash-lite";

// Feature switches also cover paths that previously hardcoded 2.5 Flash.
export const PROSE_MODEL = process.env.PROSE_MODEL?.trim() || "gemini-3.8-flash";
export const COAUTHOR_MODEL = process.env.COAUTHOR_MODEL?.trim() || "gemini-3.1-flash-lite";
export const ANALYSIS_MODEL = process.env.ANALYSIS_MODEL?.trim() || "gemini-3.1-flash-lite";
export const STORY_BIBLE_MODEL = process.env.STORY_BIBLE_MODEL?.trim() || "gemini-3.1-flash-lite";
export const UTILITY_MODEL = process.env.UTILITY_MODEL?.trim() || "gemini-3.1-flash-lite";

function thinkingConfig(model: string, budget?: number, level?: "low" | "medium" | "high") {
  // A model override must not carry a legacy numeric budget into Gemini 3.
  if (model.startsWith("gemini-3")) return { thinkingLevel: level ?? "low" };
  if (budget !== undefined) return { thinkingBudget: budget };
  return { thinkingBudget: model.includes("flash") ? 0 : 1024 };
}

// Module-level singleton — reused across warm Vercel invocations.
let _auth: GoogleAuth | null = null;

function getAuth(): GoogleAuth {
  if (!_auth) {
    _auth = new GoogleAuth({
      credentials: JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON!),
      scopes: "https://www.googleapis.com/auth/cloud-platform",
    });
  }
  return _auth;
}

async function getBearerToken(): Promise<string> {
  const client = await getAuth().getClient();
  const t = await client.getAccessToken();
  return t.token!;
}

// ---------------------------------------------------------------------------
// Gemini — Embedding
// ---------------------------------------------------------------------------

/**
 * Embed a text string using text-embedding-005 (768-dim) via Vertex AI.
 * Used for Story Bible semantic search.
 *
 * NOTE: Switched from gemini-embedding-001 (AI Studio) to text-embedding-005
 * (Vertex AI). Both are 768-dim but different vector spaces — existing story
 * bible embeddings in Supabase must be re-generated via embed-project.
 */
export async function geminiEmbed(text: string): Promise<number[]> {
  await beforeAiCall("text-embedding-005");
  const tok = await getBearerToken();
  const res = await fetch(`${EMBEDDING_VERTEX}/text-embedding-005:predict`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tok}`,
    },
    body: JSON.stringify({
      instances: [{ content: text, task_type: "RETRIEVAL_DOCUMENT" }],
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Vertex embed failed (${res.status}): ${body.slice(0, 200)}`);
  }

  const data = await res.json();
  recordAiUsage("text-embedding-005");
  return data.predictions[0].embeddings.values as number[];
}

// ---------------------------------------------------------------------------
// Gemini — Generation
// ---------------------------------------------------------------------------

/**
 * Stream a Gemini response using the configured coauthor model via Vertex AI.
 * Returns the raw SSE ReadableStream — pipe it directly to the client.
 */
export async function geminiStream(
  prompt: string,
  systemPrompt?: string,
  maxTokens = 512
): Promise<ReadableStream<Uint8Array>> {
  await beforeAiCall(COAUTHOR_MODEL);
  const tok = await getBearerToken();

  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { maxOutputTokens: maxTokens, temperature: 0.85,
      thinkingConfig: thinkingConfig(COAUTHOR_MODEL) },
  };

  body.system_instruction = { parts: [{ text: withFictionContext(systemPrompt) }] };

  const res = await fetch(
    `${GENERATION_VERTEX}/${COAUTHOR_MODEL}:streamGenerateContent?alt=sse`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tok}`,
      },
      body: JSON.stringify(body),
    }
  );

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    throw new Error(`Vertex stream failed (${res.status}): ${text.slice(0, 200)}`);
  }

  return res.body;
}

/**
 * Single-shot (non-streaming) Gemini call via Vertex AI.
 */
export async function geminiGenerate(
  prompt: string,
  systemPrompt?: string,
  maxTokens = 2048,
  jsonMode = false,
  model = UTILITY_MODEL,
  thinkingBudget?: number,
  thinkingLevel?: "low" | "medium" | "high",
  signal?: AbortSignal,
  responseSchema?: Record<string, unknown>,
  temperature = 0.7
): Promise<string> {
  await beforeAiCall(model);
  const tok = await getBearerToken();

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: maxTokens,
    temperature,
  };

  if (model.startsWith("gemini-3") || thinkingBudget !== undefined || model.includes("flash") || jsonMode) {
    generationConfig.thinkingConfig = thinkingConfig(model, thinkingBudget, thinkingLevel);
  }

  if (jsonMode) {
    generationConfig.responseMimeType = "application/json";
    if (responseSchema) generationConfig.responseSchema = responseSchema;
  }

  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig,
  };

  body.system_instruction = { parts: [{ text: withFictionContext(systemPrompt) }] };

  const res = await fetch(`${GENERATION_VERTEX}/${model}:generateContent`, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tok}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Vertex generate [${model}] failed (${res.status}): ${text.slice(0, 200)}`);
  }

  const data = await res.json();
  recordAiUsage(model, data.usageMetadata);
  const candidate = data.candidates?.[0];
  if (candidate?.finishReason === "MAX_TOKENS") {
    throw new Error("Generation reached its output limit before finishing");
  }
  const text = (candidate?.content?.parts ?? [])
    .filter((part: { thought?: boolean; text?: string }) => !part.thought && typeof part.text === "string")
    .map((part: { text: string }) => part.text).join("");
  if (!text) {
    const reason = candidate?.finishReason ?? data.promptFeedback?.blockReason ?? "empty";
    throw new Error(`Gemini returned no text (${reason})`);
  }
  return text;
}

/**
 * Multi-turn chat with Gemini using proper alternating user/model turns.
 * Use this instead of geminiGenerate when conversation history matters.
 */
export async function geminiChat(
  history: Array<{ role: "user" | "assistant"; content: string }>,
  message: string,
  systemPrompt?: string,
  maxTokens = 600,
  model = COAUTHOR_MODEL
): Promise<string> {
  await beforeAiCall(model);
  const tok = await getBearerToken();

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: maxTokens,
    temperature: 0.85,
  };
  generationConfig.thinkingConfig = thinkingConfig(model);

  // Map history to Gemini's role format (assistant → model).
  // Gemini requires the sequence to start with a user turn and strictly alternate.
  // Drop any leading assistant messages and merge consecutive same-role turns.
  const rawTurns: { role: "user" | "model"; text: string }[] = history
    .filter((m) => m.content?.trim())
    .map((m) => ({ role: (m.role === "assistant" ? "model" : "user") as "user" | "model", text: m.content }));

  const normalized: { role: "user" | "model"; text: string }[] = [];
  for (const turn of rawTurns) {
    if (normalized.length === 0) {
      if (turn.role !== "user") continue; // skip leading model turns
      normalized.push(turn);
    } else if (turn.role === normalized[normalized.length - 1].role) {
      // Merge consecutive same-role messages
      normalized[normalized.length - 1].text += "\n" + turn.text;
    } else {
      normalized.push(turn);
    }
  }

  const contents: Array<{ role: string; parts: Array<{ text: string }> }> = [
    ...normalized.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
    { role: "user", parts: [{ text: message }] },
  ];

  const body: Record<string, unknown> = {
    contents,
    generationConfig,
    system_instruction: { parts: [{ text: withFictionContext(systemPrompt) }] },
  };

  const res = await fetch(`${GENERATION_VERTEX}/${model}:generateContent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tok}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Vertex chat [${model}] failed (${res.status}): ${text.slice(0, 200)}`);
  }

  const data = await res.json();
  recordAiUsage(model, data.usageMetadata);
  const candidate = data.candidates?.[0];
  if (candidate?.finishReason === "MAX_TOKENS") {
    throw new Error("Generation reached its output limit before finishing");
  }
  const text = (candidate?.content?.parts ?? [])
    .filter((part: { thought?: boolean; text?: string }) => !part.thought && typeof part.text === "string")
    .map((part: { text: string }) => part.text)
    .join("");
  if (!text) {
    const reason = candidate?.finishReason ?? data.promptFeedback?.blockReason ?? "empty";
    throw new Error(`Gemini returned no text (${reason})`);
  }
  return text;
}

// ---------------------------------------------------------------------------
// OpenRouter  (with automatic fallback to next free model)
// ---------------------------------------------------------------------------

// Free models in priority order. The requested model is tried first;
// if it fails or is at capacity the next one is tried automatically.
// Keep this list updated — free model availability changes on OpenRouter.
const FREE_MODELS = [
  "meta-llama/llama-3.1-8b-instruct:free",
  "meta-llama/llama-3.2-3b-instruct:free",
  "google/gemma-2-9b-it:free",
  "qwen/qwen-2.5-7b-instruct:free",
  "microsoft/phi-3-mini-128k-instruct:free",
];

export type OpenRouterMessage = { role: "user" | "assistant" | "system"; content: string };

/**
 * Call OpenRouter with automatic fallback across free models.
 * Pass the preferred model as the first argument; it will try others
 * if the first is at capacity or returns an error.
 */
export async function openRouterCall(
  preferredModel: string,
  messages: OpenRouterMessage[],
  maxTokens = 1000
): Promise<string> {
  const modelsToTry = [
    preferredModel,
    ...FREE_MODELS.filter((m) => m !== preferredModel),
  ];

  let lastError = "";

  for (const model of modelsToTry) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000); // 30s timeout

    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
          "HTTP-Referer": "https://xvaultstudio.tech",
          "X-Title": "XVault Studio",
        },
        body: JSON.stringify({ model, messages, max_tokens: maxTokens }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const body = await res.text().catch(() => "");
        lastError = `${model} → HTTP ${res.status}: ${body.slice(0, 200)}`;
        console.error(`[openrouter] ${lastError}`);
        continue;
      }

      const data = await res.json();
      const content: string | undefined =
        data.choices?.[0]?.message?.content;

      if (content) return content;

      lastError = `${model} → empty response`;
      console.error(`[openrouter] ${lastError}`);
    } catch (err) {
      lastError = `${model} → ${String(err)}`;
      console.error(`[openrouter] ${lastError}`);
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new Error(`All OpenRouter models failed. Last error: ${lastError}`);
}
