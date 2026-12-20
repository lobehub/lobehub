import { reportLargeAllocation } from '@lobechat/const/largeAllocation';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readBlobWithLimit, RemoteBinaryTooLargeError } from './readBlobWithLimit';

vi.mock('@lobechat/const/largeAllocation', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reportLargeAllocation: vi.fn(() => false),
}));

afterEach(() => {
  vi.mocked(reportLargeAllocation).mockClear();
});

const streamOf = (chunks: Uint8Array[], onCancel?: () => void) =>
  new ReadableStream<Uint8Array>({
    cancel() {
      onCancel?.();
    },
    pull(controller) {
      const next = chunks.shift();
      if (next) controller.enqueue(next);
      else controller.close();
    },
  });

describe('readBlobWithLimit', () => {
  it('rejects with a typed RangeError carrying the byte cap', async () => {
    const error = await readBlobWithLimit(new Response(new Uint8Array(6)), 5).catch((e) => e);

    expect(error).toBeInstanceOf(RemoteBinaryTooLargeError);
    expect(error).toBeInstanceOf(RangeError);
    expect(error.maxBytes).toBe(5);
  });

  it('returns the full body with its content type when under the cap', async () => {
    const response = new Response(new Uint8Array([1, 2, 3, 4]), {
      headers: { 'content-type': 'image/png' },
    });

    const blob = await readBlobWithLimit(response, 10);

    expect(blob.size).toBe(4);
    expect(blob.type).toBe('image/png');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it('accepts a body exactly at the cap', async () => {
    const blob = await readBlobWithLimit(new Response(new Uint8Array(5)), 5);

    expect(blob.size).toBe(5);
  });

  it('uses an empty type when content-type is missing', async () => {
    const response = new Response(streamOf([new Uint8Array([1])]));

    const blob = await readBlobWithLimit(response, 10);

    expect(blob.type).toBe('');
  });

  it('concatenates multiple chunks in order', async () => {
    const response = new Response(streamOf([new Uint8Array([1, 2]), new Uint8Array([3])]));

    const blob = await readBlobWithLimit(response, 10);

    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('rejects early and cancels the body when content-length exceeds the cap', async () => {
    const cancel = vi.fn();
    const response = new Response(streamOf([new Uint8Array(20)], cancel), {
      headers: { 'content-length': '20' },
    });

    await expect(readBlobWithLimit(response, 10)).rejects.toThrow(RangeError);
    expect(cancel).toHaveBeenCalled();
  });

  it('includes the byte limit in the error message', async () => {
    const response = new Response(new Uint8Array(3), { headers: { 'content-length': '3' } });

    await expect(readBlobWithLimit(response, 2)).rejects.toThrow('2-byte download limit');
  });

  it('enforces the cap on a streamed body without content-length and cancels it', async () => {
    const cancel = vi.fn();
    const response = new Response(
      streamOf([new Uint8Array(6), new Uint8Array(6), new Uint8Array(6)], cancel),
    );

    await expect(readBlobWithLimit(response, 10)).rejects.toThrow(RangeError);
    expect(cancel).toHaveBeenCalled();
  });

  it('does not trust a content-length smaller than the actual body', async () => {
    const response = new Response(streamOf([new Uint8Array(20)]), {
      headers: { 'content-length': '1' },
    });

    await expect(readBlobWithLimit(response, 10)).rejects.toThrow(RangeError);
  });

  it('falls back to blob() when the response has no body stream', async () => {
    const blob = new Blob([new Uint8Array(4)], { type: 'image/jpeg' });
    const response = { blob: async () => blob, body: null, headers: new Headers() } as Response;

    await expect(readBlobWithLimit(response, 10)).resolves.toBe(blob);
  });

  it('rejects an oversized blob when the response has no body stream', async () => {
    const response = {
      blob: async () => new Blob([new Uint8Array(11)]),
      body: null,
      headers: new Headers(),
    } as Response;

    await expect(readBlobWithLimit(response, 10)).rejects.toThrow(RangeError);
  });

  it('propagates a stream error that happens partway through', async () => {
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(new Uint8Array([1, 2]));
        } else {
          controller.error(new Error('connection reset'));
        }
      },
    });

    await expect(readBlobWithLimit(new Response(body), 10)).rejects.toThrow('connection reset');
  });

  describe('large-allocation log', () => {
    it('reports the received size under the caller op', async () => {
      await readBlobWithLimit(new Response(new Uint8Array(4)), 10, 'imageUrlToBase64');

      expect(reportLargeAllocation).toHaveBeenCalledWith({
        bytes: 4,
        limitBytes: 10,
        op: 'imageUrlToBase64',
      });
    });

    it('reports a refusal on the declared size', async () => {
      const response = new Response(new Uint8Array(1), { headers: { 'content-length': '50' } });

      await expect(readBlobWithLimit(response, 10, 'videoUrlToBase64')).rejects.toThrow(
        RemoteBinaryTooLargeError,
      );
      expect(reportLargeAllocation).toHaveBeenCalledWith({
        bytes: 50,
        limitBytes: 10,
        op: 'videoUrlToBase64',
        rejected: true,
      });
    });

    it('reports a refusal of a streamed body without content-length', async () => {
      const response = new Response(streamOf([new Uint8Array(6), new Uint8Array(6)]));

      await expect(readBlobWithLimit(response, 10)).rejects.toThrow(RangeError);
      expect(reportLargeAllocation).toHaveBeenCalledWith({
        bytes: 12,
        limitBytes: 10,
        op: 'readBlobWithLimit',
        rejected: true,
      });
    });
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
