/** Keep a verified reply request alive without streaming unverified dialogue. */
export function characterEventResponse(work: () => Promise<Response>): Response {
  const encoder = new TextEncoder();
  let closed = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(text)); }
        catch { closed = true; if (heartbeat) clearInterval(heartbeat); }
      };
      write(": connected\n\n");
      heartbeat = setInterval(() => write(": keep-alive\n\n"), 10000);
      void Promise.resolve().then(work).then(async (response) => {
        const body = await response.json();
        write(`event: result\ndata: ${JSON.stringify({ status: response.status, body, serverTiming: response.headers.get("Server-Timing") })}\n\n`);
      }).catch(() => {
        write(`event: result\ndata: ${JSON.stringify({ status: 503, body: { error: "Character chat could not finish this request. Please try sending again." } })}\n\n`);
      }).finally(() => {
        if (heartbeat) clearInterval(heartbeat);
        if (!closed) { closed = true; controller.close(); }
      });
    },
    cancel() {
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      // The reserved operation may already be committing. Let it finish so a
      // retry with the same request ID can retrieve the saved response safely.
    },
  });
  return new Response(stream, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "private, no-cache, no-transform",
    "X-Accel-Buffering": "no",
  } });
}

function responseError(status: number, body: Record<string, unknown>) {
  const message = typeof body.error === "string" ? body.error :
    status === 504 || status === 408 ? "Character chat timed out. Please try sending again." :
    status === 401 ? "Please sign in again to continue the conversation." :
    "Character chat is temporarily unavailable. Please try again.";
  return Object.assign(new Error(message), { status, code: typeof body.code === "string" ? body.code : undefined });
}

/** Accept both the existing JSON protocol and the verified-result event stream. */
export async function readCharacterResponse(response: Response) {
  if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream")) {
    const body = await response.json().catch(() => null);
    if (!response.ok) throw responseError(response.status, body && typeof body === "object" ? body : {});
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Character chat returned an incomplete response. Please try again.");
    return body;
  }
  if (!response.body) throw new Error("The character-chat connection closed. Please try sending again.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      if (buffer.length > 200000) throw new Error("Character chat returned an invalid response. Please try again.");
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (!/^event: result\r?$/m.test(block)) continue;
        const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
        let result;
        try { result = JSON.parse(data); }
        catch { throw new Error("Character chat returned an incomplete response. Please try sending again."); }
        if (!Number.isInteger(result?.status) || result.status < 100 || result.status > 599 ||
          !result.body || typeof result.body !== "object" || Array.isArray(result.body)) throw new Error("Character chat returned an invalid response. Please try again.");
        if (result.status >= 400) throw responseError(result.status, result.body);
        return result.body;
      }
      if (done) throw new Error("The connection ended before the reply arrived. Your message is still here; try sending it again.");
    }
  } finally { await reader.cancel().catch(() => {}); }
}

/** A broken stream must not start another generation or consume another turn. */
export async function sendCharacterMessage(
  url: string,
  body: { projectId: string; requestId: string; message: string },
  options: { fetcher?: typeof fetch; now?: () => number; wait?: (ms: number) => Promise<void>; onProgress?: (phase: "memory" | "reply") => void; resume?: boolean; signal?: AbortSignal } = {},
) {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? (() => performance.now());
  const wait = options.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let deadline = now() + 185000;
  let durableAcknowledged = Boolean(options.resume);
  let originalError: unknown;
  try {
    if (options.resume) throw new Error("Resume saved request");
    const admission = await readCharacterResponse(await fetcher(url, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      // Admission only persists a job; it must not hold the UI for three
      // minutes if its acknowledgement is lost. Recover the same ID by GET.
      body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
    }));
    if (admission.status !== "pending") return admission;
    deadline = now() + 900000;
    durableAcknowledged = true;
    options.onProgress?.(admission.phase === "reply" ? "reply" : "memory");
  } catch (error) {
    const known = error as { status?: unknown; code?: unknown } | null;
    if (typeof known?.status === "number" && known.code !== "busy") throw error;
    originalError = error;
  }
  if (options.resume) deadline = now() + 900000;
  const query = new URLSearchParams({ projectId: body.projectId, requestId: body.requestId });
  let failedChecks = 0;
  while (now() < deadline) {
    if (options.signal?.aborted) throw new DOMException("View closed", "AbortError");
    let result;
    try {
      result = await readCharacterResponse(await fetcher(`${url}?${query}`, {
        method: "GET", cache: "no-store", signal: AbortSignal.timeout(Math.max(1, Math.min(10000, deadline - now()))),
      }));
      failedChecks = 0;
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      if (typeof status === "number" && status >= 400 && status < 500) throw error;
      if (++failedChecks >= 3) throw originalError ?? new Error("The connection was interrupted. Your message is saved; reopen this conversation to resume.");
      await wait(4000);
      continue;
    }
    if (result.phase === "memory" || result.phase === "reply") {
      options.onProgress?.(result.phase);
      // A lost admission response does not turn an acknowledged durable job
      // back into a legacy three-minute stream. Extend once, never per poll.
      if (result.status === "pending" && !durableAcknowledged) {
        durableAcknowledged = true;
        deadline = now() + 900000;
      }
    }
    if (result.status === "accepted") {
      if (result.turn?.id !== body.requestId || result.turn.user_text !== body.message || typeof result.turn.reply !== "string" || !result.turn.reply.trim()) {
        throw new Error("The saved reply did not match this message. Please try sending again.");
      }
      return { ...result, recovered: Boolean(options.resume || originalError) };
    }
    if (result.status === "failed") throw new Error("This reply could not be completed. Please send again; your allowance has not been used.");
    if (result.status === "expired") throw new Error("This reply took too long. Please send again; your allowance has not been used.");
    if (result.status !== "pending") throw new Error("Character chat returned an invalid request status. Please try again.");
    await wait(1500);
  }
  throw new Error("The reply is still pending. You can reopen this conversation to check it; your message is saved.");
}

export function characterConnectionMessage(error: unknown): string {
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) {
    return "The connection was interrupted. Check your connection and try again.";
  }
  return error instanceof Error ? error.message : "Could not connect to character chat. Please try again.";
}
