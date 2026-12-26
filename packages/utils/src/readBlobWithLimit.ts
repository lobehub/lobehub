import { reportLargeAllocation } from '@lobechat/const/largeAllocation';

const sizeLimitError = (maxBytes: number) =>
  new RangeError(`Remote binary exceeds the ${maxBytes}-byte download limit`);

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
 * - A blob, or throws RangeError after cancelling an oversized response.
 */
export const readBlobWithLimit = async (
  response: Response,
  maxBytes: number,
  /** Names the caller in the large-allocation log. */
  op = 'readBlobWithLimit',
): Promise<Blob> => {
  const reject = (bytes: number) => {
    reportLargeAllocation({ bytes, limitBytes: maxBytes, op, rejected: true });
    return sizeLimitError(maxBytes);
  };

  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw reject(declaredLength);
  }

  if (!response.body) {
    const blob = await response.blob();
    if (blob.size > maxBytes) throw reject(blob.size);
    reportLargeAllocation({ bytes: blob.size, limitBytes: maxBytes, op });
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
        throw reject(receivedBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  reportLargeAllocation({ bytes: receivedBytes, limitBytes: maxBytes, op });

  const bytes = new Uint8Array(receivedBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new Blob([bytes], { type: response.headers.get('content-type') || '' });
};
