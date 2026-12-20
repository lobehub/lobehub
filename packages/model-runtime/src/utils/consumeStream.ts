/**
 * Consumes a Response stream completely to ensure all callbacks are executed
 * @param response - The Response object with a ReadableStream body
 * @returns Promise that resolves when the stream is fully consumed
 *
 * @example
 * ```ts
 * const response = await modelRuntime.chat(payload, {
 *   callback: {
 *     onText: async (text) => {
 *       await saveToDatabase(text);
 *     }
 *   }
 * });
 *
 * // Ensure all callbacks complete before proceeding
 * await consumeStreamUntilDone(response);
 * ```
 */
export async function consumeStreamUntilDone(
  response: Response,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.body) {
    signal?.throwIfAborted();
    return;
  }

  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel(signal?.reason).catch(() => {});
  };
  try {
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
    while (true) {
      signal?.throwIfAborted();
      const { done } = await reader.read();
      if (done) break;
    }
    signal?.throwIfAborted();
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

/**
 * Answer a JSON-mode chat with the raw provider body. Usage callbacks only fire inside the
 * stream transform, so drain it first; otherwise `onFinal` never reports usage and usage
 * tracking (billing, tracing) silently sees nothing.
 */
export async function respondJsonAfterStream(
  streamingResponse: Response,
  body: unknown,
): Promise<Response> {
  await consumeStreamUntilDone(streamingResponse);
  return Response.json(body);
}
