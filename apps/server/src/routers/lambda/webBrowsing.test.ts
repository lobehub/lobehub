// @vitest-environment node
import { SSRFBlockedError } from '@lobechat/ssrf-safe-fetch';
import { imageUrlToBase64 } from '@lobechat/utils/imageToBase64';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { webBrowsingRouter } from './webBrowsing';

vi.mock('@lobechat/utils/imageToBase64', () => ({
  imageUrlToBase64: vi.fn(),
}));

describe('webBrowsingRouter.readRemoteImages', () => {
  const caller = webBrowsingRouter.createCaller({ userId: 'test-user' } as any);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns successful images and isolates URL, size, format, and SSRF failures', async () => {
    vi.mocked(imageUrlToBase64).mockImplementation(async (url) => {
      if (url === 'https://example.com/ok.png') {
        return { base64: 'iVBORw0KGgo=', mimeType: 'image/png' };
      }
      if (url === 'https://example.com/large.png') {
        throw new RangeError('Remote binary exceeds the download limit');
      }
      if (url === 'https://example.com/icon.svg') {
        return { base64: 'PHN2Zz4=', mimeType: 'image/svg+xml' };
      }
      if (url === 'https://internal.example.com/private.png') {
        throw new SSRFBlockedError('SSRF blocked: private address');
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
        'https://example.com/failure.png',
      ],
    });

    expect(results).toEqual([
      {
        base64: 'iVBORw0KGgo=',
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
      { error: 'failed to fetch image', url: 'https://example.com/failure.png' },
    ]);
    expect(imageUrlToBase64).toHaveBeenCalledWith('https://example.com/ok.png', {
      maxBytes: 5 * 1024 * 1024,
    });
    expect(JSON.stringify(results)).not.toContain('token=secret');
  });

  it('limits downloads to four concurrent requests', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    vi.mocked(imageUrlToBase64).mockImplementation(async (url) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return { base64: 'AA==', mimeType: 'image/png', url };
    });

    const { results } = await caller.readRemoteImages({
      urls: Array.from({ length: 6 }, (_, index) => `https://example.com/${index}.png`),
    });

    expect(results).toHaveLength(6);
    expect(maxInFlight).toBe(4);
  });

  it('rejects more than 12 URLs at the input boundary', async () => {
    await expect(
      caller.readRemoteImages({
        urls: Array.from({ length: 13 }, (_, index) => `https://example.com/${index}.png`),
      }),
    ).rejects.toThrow();
    expect(imageUrlToBase64).not.toHaveBeenCalled();
  });
});
