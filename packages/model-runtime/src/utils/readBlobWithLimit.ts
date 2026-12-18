/**
 * A remote file was larger than the byte cap the caller allows. Typed so provider
 * runtimes can map it to a non-retryable user error instead of a generic runtime failure.
 * Still a `RangeError` for callers that only check that.
 */
export class RemoteBinaryTooLargeError extends RangeError {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Remote binary exceeds the ${maxBytes}-byte download limit`);
    this.name = 'RemoteBinaryTooLargeError';
    this.maxBytes = maxBytes;
  }
}

const sizeLimitError = (maxBytes: number) => new RemoteBinaryTooLargeError(maxBytes);

/**
 * Read a response body while enforcing a byte limit, including chunked responses.
 *
 * Use when:
 * - Downloading a remote file into memory for a bounded preview or conversion.
 *
 * Expects:
 * - An unread response and a positive maximum byte count.
 *
 * Returns:
 * - A blob, or throws RemoteBinaryTooLargeError (a RangeError) after cancelling an oversized response.
 */
export const readBlobWithLimit = async (response: Response, maxBytes: number): Promise<Blob> => {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw sizeLimitError(maxBytes);
  }

  if (!response.body) {
    const blob = await response.blob();
    if (blob.size > maxBytes) throw sizeLimitError(maxBytes);
    return blob;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let receivedBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      receivedBytes += value.byteLength;
      if (receivedBytes > maxBytes) {
        // A transport cleanup failure must not hide the download limit error.
        await reader.cancel().catch(() => {});
        throw sizeLimitError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(receivedBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new Blob([bytes], { type: response.headers.get('content-type') || '' });
};
