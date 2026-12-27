// @vitest-environment node
import { DEFAULT_REMOTE_BINARY_MAX_BYTES } from '@lobechat/const/largeAllocation';
import { ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { imageUrlToBase64 } from './imageToBase64';
import { RemoteBinaryTooLargeError } from './readBlobWithLimit';

vi.mock('@lobechat/ssrf-safe-fetch', () => ({
  ssrfSafeFetch: vi.fn(),
}));

describe('imageUrlToBase64', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should cap the server-side download itself, not only the buffered result', async () => {
    vi.mocked(ssrfSafeFetch).mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));

    await imageUrlToBase64('https://example.com/a.bin', { maxBytes: 3 });

    // One byte over the limit is read so an oversized body is detected instead of truncated.
    expect(ssrfSafeFetch).toHaveBeenCalledWith('https://example.com/a.bin', undefined, {
      maxContentLength: 4,
    });
  });

  it('should reject a body longer than maxBytes without content-length', async () => {
    vi.mocked(ssrfSafeFetch).mockResolvedValue(new Response(new Uint8Array([1, 2, 3, 4])));

    await expect(imageUrlToBase64('https://example.com/a.bin', { maxBytes: 3 })).rejects.toThrow(
      RangeError,
    );
  });

  it('should reject an error response instead of encoding its page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(ssrfSafeFetch).mockResolvedValue(new Response('<html></html>', { status: 404 }));

    await expect(imageUrlToBase64('https://example.com/a.png')).rejects.toThrow('HTTP 404');
  });

  it('should pass the abort signal to the download', async () => {
    vi.mocked(ssrfSafeFetch).mockResolvedValue(new Response(new Uint8Array([1])));
    const signal = AbortSignal.timeout(1000);

    await imageUrlToBase64('https://example.com/a.bin', { signal });

    expect(ssrfSafeFetch).toHaveBeenCalledWith(
      'https://example.com/a.bin',
      { signal },
      { maxContentLength: DEFAULT_REMOTE_BINARY_MAX_BYTES + 1 },
    );
  });

  it('caps the download at DEFAULT_REMOTE_BINARY_MAX_BYTES when no maxBytes is given', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const declared = DEFAULT_REMOTE_BINARY_MAX_BYTES + 1;
    vi.mocked(ssrfSafeFetch).mockResolvedValue(
      new Response(new Uint8Array([1]), { headers: { 'content-length': String(declared) } }),
    );

    await expect(imageUrlToBase64('https://example.com/huge.mp4')).rejects.toThrow(
      RemoteBinaryTooLargeError,
    );

    const line = JSON.parse(warn.mock.calls[0][0] as string);
    expect(line).toMatchObject({
      bytes: declared,
      event: 'memory.large_allocation',
      limitBytes: DEFAULT_REMOTE_BINARY_MAX_BYTES,
      op: 'imageUrlToBase64',
      rejected: true,
    });
    warn.mockRestore();
  });
});
