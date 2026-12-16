/** Keep a verified reply request alive without streaming unverified dialogue. */
export function characterEventResponse(work: () => Promise<Response>): Response {
  const encoder = new TextEncoder();
  let closed = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => { if (!closed) controller.enqueue(encoder.encode(text)); };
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

export function characterConnectionMessage(error: unknown): string {
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) {
    return "The connection was interrupted. Check your connection and try again.";
  }
  return error instanceof Error ? error.message : "Could not connect to character chat. Please try again.";
}
