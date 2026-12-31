/** Request-scoped abuse protection. No global spending cap or new credit allowance. */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { createServerSupabaseClient, createServiceClient } from "@/lib/auth";
import type { SupabaseClient } from "@supabase/supabase-js";

type Context = {
  id: string; userId: string; client: SupabaseClient;
  calls: number; inputTokens: number; outputTokens: number; cachedTokens: number;
  models: Set<string>; fingerprint: string; feature: string;
  admission?: Promise<void>; admitted?: boolean; rejection?: Response;
};
const storage = new AsyncLocalStorage<Context>();
export const aiRequestContext = () => storage.getStore();

/** Only numeric usage counters and model names are retained, never manuscript text. */
export function recordAiUsage(model: string, usage?: Record<string, unknown>) {
  const context = storage.getStore();
  if (!context) return;
  context.models.add(model);
  const count = (key: string) => typeof usage?.[key] === "number"
    ? Math.max(0, Number(usage[key])) : 0;
  context.inputTokens += count("promptTokenCount");
  context.outputTokens += count("candidatesTokenCount") + count("thoughtsTokenCount");
  context.cachedTokens += count("cachedContentTokenCount");
}

export async function beforeAiCall(model: string) {
  const context = storage.getStore();
  // Fail closed in the deployed app if a new provider path omits admission.
  if (!context && process.env.VERCEL_ENV === "production") {
    throw new Error("AI request admission is required");
  }
  if (context) { await ensureAiAdmission(); context.calls++; context.models.add(model); }
}

export function withAiRequest<R extends Request, A extends unknown[]>(handler: (request: R, ...args: A) => Promise<Response>) {
  return async (request: R, ...args: A): Promise<Response> => {
    const supabase = await createServerSupabaseClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
    // Hash only; do not store the request body or manuscript in the admission table.
    const hash = createHash("sha256").update(new URL(request.url).pathname).update("\0");
    const reader = request.clone().body?.getReader();
    let bytes = 0;
    if (reader) {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > 2 * 1024 * 1024) {
            void reader.cancel();
            return Response.json({ error: "Request is too large. Submit a smaller selection." }, { status: 413 });
          }
          hash.update(value);
        }
      } finally { reader.releaseLock(); }
    }
    const fingerprint = hash.digest("hex");
    const context: Context = { id: randomUUID(), userId: user.id, client: createServiceClient(),
      calls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, models: new Set(),
      fingerprint, feature: new URL(request.url).pathname };
    return storage.run(context, async () => {
      try {
        const response = await handler(request, ...args);
        return context.rejection ?? response;
      } catch (error) {
        if (context.rejection) return context.rejection;
        throw error;
      }
      finally {
        if (context.admitted) {
        const { error: finishError } = await context.client.rpc("finish_ai_operation", {
          p_id: context.id, p_user_id: user.id,
          p_usage: { calls: context.calls, input_tokens: context.inputTokens,
            output_tokens: context.outputTokens, cached_tokens: context.cachedTokens, models: [...context.models] },
        });
        if (finishError) console.error("[ai-admission] Release failed:", finishError.message);
        }
      }
    });
  };
}

/** One claim per HTTP request, including parallel embedding batches. */
export async function ensureAiAdmission(): Promise<void> {
  const context = storage.getStore();
  if (!context) throw new Error("AI request admission is required");
  context.admission ??= (async () => {
    const { data, error } = await context.client.rpc("begin_ai_operation", {
      p_id: context.id, p_user_id: context.userId,
      p_fingerprint: context.fingerprint, p_feature: context.feature,
    });
    if (error) {
      context.rejection = Response.json({ error: "AI service temporarily unavailable" }, { status: 503 });
      throw new Error("AI admission unavailable");
    }
    if (!data?.allowed) {
      context.rejection = Response.json({ error: data?.reason === "duplicate"
        ? "This request is already running. Please wait for it to finish."
        : "Please let your current requests finish, then try again.", reason: data?.reason },
        { status: 429, headers: { "Retry-After": "10" } });
      throw new Error("AI admission denied");
    }
    context.admitted = true;
  })();
  return context.admission;
}
