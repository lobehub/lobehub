/**
 * Consumes a Response stream completely to ensure all callbacks are executed
 * @param response - The Response object with a ReadableStream body
 * @param onChunk - Called for each chunk, also for one that no callback reports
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
  onChunk?: () => void,
): Promise<void> {
  if (!response.body) {
    return;
  }

  const reader = response.body.getReader();
  try {
    while (true) {
      const { done } = await reader.read();
      if (done) break;
      onChunk?.();
    }
  } finally {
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
