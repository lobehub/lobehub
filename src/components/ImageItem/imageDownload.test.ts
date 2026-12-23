import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  downloadImageWithProgress,
  getCachedImageObjectUrl,
  getDownloadPercent,
  getImageCacheKey,
  ImageDownloadHttpError,
  resetImageDownloadCache,
  resolveImageSource,
  shouldTrackImageDownload,
} from './imageDownload';

const streamOf = (chunks: number[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const size of chunks) controller.enqueue(new Uint8Array(size));
      controller.close();
    },
  });

beforeEach(() => {
  resetImageDownloadCache();
  let count = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:image-${++count}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('shouldTrackImageDownload', () => {
  it('leaves local copies and small images to plain <img> loading', () => {
    expect(shouldTrackImageDownload({ url: 'blob:local' })).toBe(false);
    expect(shouldTrackImageDownload({ url: 'data:image/png;base64,AA' })).toBe(false);
    expect(shouldTrackImageDownload({ height: 64, url: 'https://cdn.test/a.png', width: 64 })).toBe(
      false,
    );
    expect(shouldTrackImageDownload({})).toBe(false);
  });

  it('measures a large or unsized remote image', () => {
    expect(
      shouldTrackImageDownload({ height: 1200, url: 'https://cdn.test/a.png', width: 1600 }),
    ).toBe(true);
    expect(shouldTrackImageDownload({ url: 'https://cdn.test/b.png' })).toBe(true);
  });
});

describe('getDownloadPercent', () => {
  it('needs a known total', () => {
    expect(getDownloadPercent(10, undefined)).toBeUndefined();
    expect(getDownloadPercent(10, 0)).toBeUndefined();
    expect(getDownloadPercent(25, 100)).toBe(25);
    expect(getDownloadPercent(150, 100)).toBe(100);
  });
});

describe('downloadImageWithProgress', () => {
  it('reports progress from Content-Length and caches the object URL without the signature', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(streamOf([25, 25, 50]), {
          headers: { 'content-length': '100', 'content-type': 'image/png' },
        }),
      ),
    );
    const progress: number[] = [];

    const objectUrl = await downloadImageWithProgress('https://cdn.test/a.png?sig=1', {
      onProgress: (percent) => progress.push(percent),
    });

    expect(progress).toEqual([25, 50, 100]);
    expect(getCachedImageObjectUrl('https://cdn.test/a.png?sig=2')).toBe(objectUrl);
    expect(resolveImageSource(objectUrl)).toBe('https://cdn.test/a.png?sig=1');
    expect(getImageCacheKey('https://cdn.test/a.png?sig=2')).toBe('https://cdn.test/a.png');
  });

  it('rejects an HTTP error so <img> reports the expired link itself', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 403 })));

    await expect(downloadImageWithProgress('https://cdn.test/expired.png')).rejects.toBeInstanceOf(
      ImageDownloadHttpError,
    );
    // An HTTP error does not block the origin
    expect(shouldTrackImageDownload({ url: 'https://cdn.test/next.png' })).toBe(true);
  });

  it('stops measuring an origin whose fetch fails at the CORS/network level', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    await expect(downloadImageWithProgress('https://nocors.test/a.png')).rejects.toThrow();
    expect(shouldTrackImageDownload({ url: 'https://nocors.test/b.png' })).toBe(false);
  });
});
