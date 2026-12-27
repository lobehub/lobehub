// @vitest-environment node
import { SSRFBlockedError, type ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { webBrowsingRouter } from './webBrowsing';

const fetchMock = vi.hoisted(() => vi.fn<typeof ssrfSafeFetch>());

vi.mock('@lobechat/ssrf-safe-fetch', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ssrfSafeFetch: fetchMock };
});

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89,
]);
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

const imageResponse = (bytes: Uint8Array, contentType: string, contentLength = bytes.byteLength) =>
  new Response(new Uint8Array(bytes), {
    headers: {
      'content-length': String(contentLength),
      'content-type': contentType,
    },
  });

describe('webBrowsingRouter.readRemoteImages', () => {
  const caller = webBrowsingRouter.createCaller({ userId: 'test-user' } as any);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns successful images and isolates URL, size, format, and SSRF failures', async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url === 'https://example.com/ok.png') {
        return imageResponse(PNG_BYTES, 'image/png');
      }
      if (url === 'https://example.com/large.png') {
        return imageResponse(PNG_BYTES, 'image/png', 5 * 1024 * 1024 + 1);
      }
      if (url === 'https://example.com/icon.svg') {
        return imageResponse(SVG_BYTES, 'image/svg+xml');
      }
      if (url === 'https://internal.example.com/private.png') {
        throw new SSRFBlockedError('SSRF blocked: private address');
      }
      if (url === 'https://example.com/missing.png') {
        return new Response('missing', { status: 404 });
      }
      throw new Error(`Fetch failed: ${url}?token=secret`);
    });

    const { results } = await caller.readRemoteImages({
      urls: [
        'https://example.com/ok.png',
        'https://example.com/large.png',
        'https://example.com/icon.svg',
        'https://internal.example.com/private.png',
        'ftp://example.com/image.png',
        'https://example.com/missing.png',
        'https://example.com/failure.png',
      ],
    });

    expect(results).toEqual([
      {
        base64: Buffer.from(PNG_BYTES).toString('base64'),
        mimeType: 'image/png',
        url: 'https://example.com/ok.png',
      },
      { error: 'image exceeds the 5 MB size limit', url: 'https://example.com/large.png' },
      {
        error: 'unsupported image format; only JPEG, PNG, WebP, and GIF are supported',
        url: 'https://example.com/icon.svg',
      },
      {
        error: 'image URL is blocked by SSRF protection',
        url: 'https://internal.example.com/private.png',
      },
      { error: 'only http(s) image URLs are supported', url: 'ftp://example.com/image.png' },
      { error: 'failed to fetch image', url: 'https://example.com/missing.png' },
      { error: 'failed to fetch image', url: 'https://example.com/failure.png' },
    ]);

    const [calledUrl, init, ssrfOptions] = fetchMock.mock.calls[0];
    expect(calledUrl).toBe('https://example.com/ok.png');
    expect(init).toEqual({ signal: expect.any(AbortSignal) });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
    expect(ssrfOptions).toEqual({ maxContentLength: 5 * 1024 * 1024 + 1 });
    expect(JSON.stringify(results)).not.toContain('token=secret');
  });

  it('maps a timeout to a per-image error without failing the batch', async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url === 'https://example.com/slow.png') {
        const error = new Error('The operation was aborted due to timeout');
        error.name = 'TimeoutError';
        throw error;
      }
      return imageResponse(PNG_BYTES, 'image/png');
    });

    const { results } = await caller.readRemoteImages({
      urls: ['https://example.com/slow.png', 'https://example.com/ok.png'],
    });

    expect(results).toEqual([
      { error: 'image download timed out after 15s', url: 'https://example.com/slow.png' },
      {
        base64: Buffer.from(PNG_BYTES).toString('base64'),
        mimeType: 'image/png',
        url: 'https://example.com/ok.png',
      },
    ]);
  });

  it('limits downloads to four concurrent requests', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    fetchMock.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return imageResponse(PNG_BYTES, 'image/png');
    });

    const { results } = await caller.readRemoteImages({
      urls: Array.from({ length: 6 }, (_, index) => `https://example.com/${index}.png`),
    });

    expect(results).toHaveLength(6);
    expect(results.every((result) => !result.error)).toBe(true);
    expect(maxInFlight).toBe(4);
  });

  it('rejects more than 12 URLs at the input boundary', async () => {
    await expect(
      caller.readRemoteImages({
        urls: Array.from({ length: 13 }, (_, index) => `https://example.com/${index}.png`),
      }),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
