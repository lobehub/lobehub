import { describe, expect, it, vi } from 'vitest';

import { readBlobWithLimit } from './readBlobWithLimit';

const encoder = new TextEncoder();

/** Build a streaming Response that delivers chunks one by one and reports cancellation. */
const chunkedResponse = (chunks: Uint8Array[], init: ResponseInit = {}, onCancel?: () => void) => {
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    cancel: () => onCancel?.(),
    pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else controller.close();
    },
  });
  return new Response(stream, init);
};

/** A response-like object with no body, forcing the blob() fallback. */
const bodylessResponse = (blob: Blob, headers: Record<string, string> = {}) =>
  ({ blob: async () => blob, body: null, headers: new Headers(headers) }) as unknown as Response;

describe('readBlobWithLimit', () => {
  it('returns the full body when it is under the limit', async () => {
    const blob = await readBlobWithLimit(new Response('hello'), 100);

    expect(blob.size).toBe(5);
    expect(await blob.text()).toBe('hello');
  });

  it('accepts a body whose size equals maxBytes', async () => {
    const blob = await readBlobWithLimit(new Response('12345'), 5);

    expect(blob.size).toBe(5);
  });

  it('accepts an empty body', async () => {
    const blob = await readBlobWithLimit(new Response(''), 5);

    expect(blob.size).toBe(0);
  });

  it('rejects from content-length alone, before reading, and cancels the body', async () => {
    const cancel = vi.fn();
    const response = chunkedResponse(
      [encoder.encode('abc')],
      { headers: { 'content-length': '99' } },
      cancel,
    );

    await expect(readBlobWithLimit(response, 5)).rejects.toThrow(RangeError);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('includes the limit in the error message', async () => {
    const response = new Response('abc', { headers: { 'content-length': '99' } });

    await expect(readBlobWithLimit(response, 5)).rejects.toThrow(
      'Remote binary exceeds the 5-byte download limit',
    );
  });

  it('does not reject when content-length equals maxBytes', async () => {
    const response = new Response('12345', { headers: { 'content-length': '5' } });

    const blob = await readBlobWithLimit(response, 5);

    expect(blob.size).toBe(5);
  });

  it('still throws RangeError when cancelling the body fails', async () => {
    const response = {
      body: { cancel: () => Promise.reject(new Error('boom')) },
      headers: new Headers({ 'content-length': '99' }),
    } as unknown as Response;

    await expect(readBlobWithLimit(response, 5)).rejects.toThrow(RangeError);
  });

  it('throws RangeError for an oversized content-length when there is no body', async () => {
    const response = bodylessResponse(new Blob(['a']), { 'content-length': '99' });

    await expect(readBlobWithLimit(response, 5)).rejects.toThrow(RangeError);
  });

  it('rejects a chunked body without content-length once it crosses the limit and cancels', async () => {
    const cancel = vi.fn();
    const response = chunkedResponse(
      [encoder.encode('abc'), encoder.encode('def'), encoder.encode('ghi')],
      {},
      cancel,
    );

    await expect(readBlobWithLimit(response, 5)).rejects.toThrow(RangeError);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('rejects when only the last chunk pushes the total over the limit', async () => {
    const response = chunkedResponse([
      encoder.encode('abcd'),
      encoder.encode('e'),
      encoder.encode('f'),
    ]);

    await expect(readBlobWithLimit(response, 5)).rejects.toThrow(RangeError);
  });

  it('accepts a chunked body that lands exactly on the limit and preserves byte order', async () => {
    const response = chunkedResponse([encoder.encode('abc'), encoder.encode('de')]);

    const blob = await readBlobWithLimit(response, 5);

    expect(await blob.text()).toBe('abcde');
  });

  it('enforces the real byte count when content-length understates the body', async () => {
    const response = chunkedResponse([encoder.encode('abcdefgh')], {
      headers: { 'content-length': '1' },
    });

    await expect(readBlobWithLimit(response, 5)).rejects.toThrow(RangeError);
  });

  it('ignores a non-numeric content-length and falls back to counting bytes', async () => {
    const small = new Response('abc', { headers: { 'content-length': 'abc' } });
    const big = chunkedResponse([encoder.encode('abcdefgh')], {
      headers: { 'content-length': 'abc' },
    });

    expect((await readBlobWithLimit(small, 5)).size).toBe(3);
    await expect(readBlobWithLimit(big, 5)).rejects.toThrow(RangeError);
  });

  it('treats an infinite content-length as unusable and counts bytes instead', async () => {
    const response = new Response('abc', { headers: { 'content-length': 'Infinity' } });

    expect((await readBlobWithLimit(response, 5)).size).toBe(3);
  });

  it('counts bytes rather than characters for multi-byte content', async () => {
    // 3 characters, 9 bytes in UTF-8
    await expect(readBlobWithLimit(new Response('你好吗'), 8)).rejects.toThrow(RangeError);
    expect((await readBlobWithLimit(new Response('你好吗'), 9)).size).toBe(9);
  });

  it('falls back to blob() when the response has no body and enforces the limit', async () => {
    expect((await readBlobWithLimit(bodylessResponse(new Blob(['abc'])), 5)).size).toBe(3);
    await expect(readBlobWithLimit(bodylessResponse(new Blob(['abcdefg'])), 5)).rejects.toThrow(
      RangeError,
    );
  });

  it('keeps the response content-type on the returned blob', async () => {
    const response = chunkedResponse([encoder.encode('{}')], {
      headers: { 'content-type': 'application/json' },
    });

    const blob = await readBlobWithLimit(response, 10);

    expect(blob.type).toBe('application/json');
  });

  it('falls back to an empty content-type when the header is missing', async () => {
    const response = chunkedResponse([encoder.encode('ab')]);

    expect((await readBlobWithLimit(response, 10)).type).toBe('');
  });
});

describe('readBlobWithLimit stream cleanup', () => {
  it('releases the reader after a successful download', async () => {
    const response = new Response('hello', { headers: { 'content-type': 'text/plain' } });
    const blob = await readBlobWithLimit(response, 5);
    expect(await blob.text()).toBe('hello');
    expect(blob.type).toBe('text/plain');
    expect(response.body?.locked).toBe(false);
  });

  it('keeps the limit error when transport cancellation rejects', async () => {
    const cancel = vi.fn().mockRejectedValue(new Error('transport disconnected'));
    const stream = new ReadableStream<Uint8Array>({
      cancel,
      start(controller) {
        controller.enqueue(new Uint8Array(6));
      },
    });
    const response = new Response(stream);

    await expect(readBlobWithLimit(response, 5)).rejects.toThrow(RangeError);
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  });

  it('releases the reader after a network failure', async () => {
    const failure = new Error('connection reset');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(failure);
      },
    });
    await expect(readBlobWithLimit(new Response(stream), 5)).rejects.toBe(failure);
    expect(stream.locked).toBe(false);
  });
});
