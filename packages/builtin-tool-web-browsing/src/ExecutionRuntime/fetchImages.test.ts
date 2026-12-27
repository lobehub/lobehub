import { describe, expect, it, vi } from 'vitest';

import { FETCH_IMAGES_BATCH_MAX_BASE64_BYTES } from './fetchImages';
import { WebBrowsingExecutionRuntime } from './index';

describe('fetchSingleImage & fetchMultiImage', () => {
  const searchService = { crawlPages: vi.fn(), webSearch: vi.fn() };

  it('rejects malformed arguments and unknown keys before fetching', async () => {
    const resolveImages = vi.fn();
    const runtime = new WebBrowsingExecutionRuntime({ resolveImages, searchService });

    const cases: Array<[string, unknown, string]> = [
      ['fetchSingleImage', null, 'non-empty "url"'],
      ['fetchSingleImage', {}, 'non-empty "url"'],
      ['fetchSingleImage', { url: '   ' }, 'non-empty "url"'],
      ['fetchSingleImage', { foo: 'x', url: 'https://example.com/a.png' }, 'foo'],
      ['fetchMultiImage', null, 'non-empty "urls"'],
      ['fetchMultiImage', { urls: [] }, 'non-empty "urls"'],
      ['fetchMultiImage', { urls: ['https://example.com/a.png', 1] }, 'non-empty "urls"'],
      ['fetchMultiImage', { extra: 1, urls: ['https://example.com/a.png'] }, 'extra'],
    ];

    for (const [method, args, expected] of cases) {
      const result = await (runtime as any)[method](args);
      expect(result.success).toBe(false);
      expect(result.error).toMatchObject({ kind: 'stop', type: 'InvalidArguments' });
      expect(result.content).toContain(expected);
    }
    expect(resolveImages).not.toHaveBeenCalled();
  });

  it('dedupes in order and truncates to CRAWL_MAX_URLS with a notice', async () => {
    const resolveImages = vi.fn(async (urls: string[]) =>
      urls.map((sourceUrl, index) => ({
        bytes: 1024,
        fileId: `file_${index}`,
        mediaType: 'image/png',
        sourceUrl,
        url: `https://app/f/${index}`,
      })),
    );
    const runtime = new WebBrowsingExecutionRuntime({ resolveImages, searchService });
    const urls = [
      'https://example.com/1.png',
      'https://example.com/1.png',
      ...Array.from({ length: 13 }, (_, index) => `https://example.com/${index + 2}.png`),
    ];

    const result = await runtime.fetchMultiImage({ urls });

    expect(resolveImages).toHaveBeenCalledWith(
      Array.from({ length: 12 }, (_, index) => `https://example.com/${index + 1}.png`),
    );
    expect(result.success).toBe(true);
    expect(
      result.content.startsWith(
        'Requested 15 image URLs (14 unique); viewing the first 12 unique images.',
      ),
    ).toBe(true);
    expect(result.content).toContain('Viewed 12 image(s):');
    expect(result.state.images).toHaveLength(12);
  });

  it('keeps valid URLs and aligns successful results with state.images by source URL', async () => {
    const resolveImages = vi.fn(async (urls: string[]) => [
      {
        bytes: 1024,
        fileId: 'file_b',
        mediaType: 'image/jpeg',
        sourceUrl: urls[1],
        url: 'https://app/f/b',
      },
      {
        bytes: 1024,
        fileId: 'file_a',
        mediaType: 'image/png',
        sourceUrl: urls[0],
        url: 'https://app/f/a',
      },
    ]);
    const runtime = new WebBrowsingExecutionRuntime({ resolveImages, searchService });

    const result = await runtime.fetchMultiImage({
      urls: [
        'ftp://example.com/a.png',
        'https://example.com/a.png',
        'https://user@example.com/b.png',
        'https://example.com/b.png',
      ],
    });

    expect(resolveImages).toHaveBeenCalledWith([
      'https://example.com/a.png',
      'https://example.com/b.png',
    ]);
    expect(result.success).toBe(true);
    expect(result.content).toContain(
      '[1] ftp://example.com/a.png -> failed: only http(s) URLs are supported',
    );
    expect(result.content).toContain(
      '[2] https://example.com/a.png -> attached as attached image #1 (image/png, file file_a)',
    );
    expect(result.content).toContain(
      '[3] https://user@example.com/b.png -> failed: URLs with embedded credentials are not supported',
    );
    expect(result.content).toContain(
      '[4] https://example.com/b.png -> attached as attached image #2 (image/jpeg, file file_b)',
    );
    expect(result.state.images).toEqual([
      { fileId: 'file_a', mediaType: 'image/png', url: 'https://app/f/a' },
      { fileId: 'file_b', mediaType: 'image/jpeg', url: 'https://app/f/b' },
    ]);
  });

  it('returns failure when no URL is valid without calling the resolver', async () => {
    const resolveImages = vi.fn();
    const runtime = new WebBrowsingExecutionRuntime({ resolveImages, searchService });

    const result = await runtime.fetchSingleImage({ url: 'javascript:alert(1)' });

    expect(result.success).toBe(false);
    expect(result.state).toBeUndefined();
    expect(result.content).toContain('Viewed 0 image(s):');
    expect(result.content).toContain('only http(s) URLs are supported');
    expect(resolveImages).not.toHaveBeenCalled();
  });

  it('degrades to an explicit unsupported message when no resolver is injected', async () => {
    const runtime = new WebBrowsingExecutionRuntime({ searchService });

    const result = await runtime.fetchSingleImage({ url: 'https://example.com/a.png' });

    expect(result.success).toBe(false);
    expect(result.state).toBeUndefined();
    expect(result.content).toContain('Image fetching is not supported');
  });

  it('reports partial and total resolver failures without throwing', async () => {
    const resolveImages = vi.fn(async (urls: string[]) => [
      { error: 'HTTP 404', sourceUrl: urls[0] },
      { fileId: 'file_ok', mediaType: 'image/webp', sourceUrl: urls[1], url: 'https://app/f/ok' },
    ]);
    const runtime = new WebBrowsingExecutionRuntime({ resolveImages, searchService });

    const partial = await runtime.fetchMultiImage({
      urls: ['https://example.com/missing.png', 'https://example.com/ok.webp'],
    });

    expect(partial.success).toBe(true);
    expect(partial.content).toContain('[1] https://example.com/missing.png -> failed: HTTP 404');
    expect(partial.state).toEqual({
      images: [{ fileId: 'file_ok', mediaType: 'image/webp', url: 'https://app/f/ok' }],
    });

    resolveImages.mockResolvedValueOnce([
      { error: 'unsupported image format', sourceUrl: 'https://example.com/a.png' },
    ]);
    const failed = await runtime.fetchSingleImage({ url: 'https://example.com/a.png' });

    expect(failed.success).toBe(false);
    expect(failed.state).toBeUndefined();
    expect(failed.content).toContain('Viewed 0 image(s):');
  });

  it('accepts inline fallback images without a fileId', async () => {
    const resolveImages = vi.fn(async (urls: string[]) => [
      {
        mediaType: 'image/png',
        sourceUrl: urls[0],
        url: 'data:image/png;base64,AAA',
      },
    ]);
    const runtime = new WebBrowsingExecutionRuntime({ resolveImages, searchService });

    const result = await runtime.fetchSingleImage({ url: 'https://example.com/a.png' });

    expect(result.success).toBe(true);
    expect(result.content).toContain(
      '[1] https://example.com/a.png -> attached as attached image #1 (image/png)',
    );
    expect(result.state).toEqual({
      images: [{ mediaType: 'image/png', url: 'data:image/png;base64,AAA' }],
    });
  });

  it('caps an inline data URL batch at 16 MiB of base64 and keeps attached numbering contiguous', async () => {
    const imageBase64Bytes = 3 * 1024 * 1024;
    const dataUrl = `data:image/png;base64,${'A'.repeat(imageBase64Bytes)}`;
    const resolveImages = vi.fn(async (urls: string[]) =>
      urls.map((sourceUrl) => ({
        mediaType: 'image/png',
        sourceUrl,
        url: dataUrl,
      })),
    );
    const runtime = new WebBrowsingExecutionRuntime({ resolveImages, searchService });
    const urls = Array.from({ length: 12 }, (_, index) => `https://example.com/${index}.png`);

    const result = await runtime.fetchMultiImage({ urls });

    const images = result.state.images as Array<{ url: string }>;
    const totalBase64Bytes = images.reduce(
      (sum, image) => sum + (image.url.split(';base64,')[1]?.length ?? 0),
      0,
    );

    expect(images).toHaveLength(5);
    expect(totalBase64Bytes).toBe(5 * imageBase64Bytes);
    expect(totalBase64Bytes).toBeLessThanOrEqual(FETCH_IMAGES_BATCH_MAX_BASE64_BYTES);
    expect(result.content).toContain('Viewed 5 image(s):');
    expect(result.content).toContain(
      '[1] https://example.com/0.png -> attached as attached image #1 (image/png)',
    );
    expect(result.content).toContain(
      '[5] https://example.com/4.png -> attached as attached image #5 (image/png)',
    );
    for (let index = 6; index <= 12; index++) {
      expect(result.content).toContain(
        `[${index}] https://example.com/${index - 1}.png -> skipped: batch size budget exceeded (16 MB total); try fetching fewer or smaller images`,
      );
    }
    expect(result.content).not.toContain('attached image #6');
    expect(result.content).toContain(
      'Some images were skipped to stay within the batch payload limit',
    );
  });

  it('accounts for stored remote image byte sizes when budgeting a batch', async () => {
    const imageBase64Bytes = 4 * 1024 * 1024;
    const resolveImages = vi.fn(async (urls: string[]) =>
      urls.map((sourceUrl, index) => ({
        bytes: imageBase64Bytes,
        fileId: `file_${index}`,
        mediaType: 'image/png',
        sourceUrl,
        url: `https://app/f/${index}`,
      })),
    );
    const runtime = new WebBrowsingExecutionRuntime({ resolveImages, searchService });
    const urls = Array.from({ length: 5 }, (_, index) => `https://example.com/${index}.png`);

    const result = await runtime.fetchMultiImage({ urls });

    expect(result.state.images).toHaveLength(4);
    expect(result.content).toContain('Viewed 4 image(s):');
    expect(result.content).toContain(
      '[4] https://example.com/3.png -> attached as attached image #4 (image/png, file file_3)',
    );
    expect(result.content).toContain(
      '[5] https://example.com/4.png -> skipped: batch size budget exceeded (16 MB total); try fetching fewer or smaller images',
    );
  });

  it('handles a resolver throwing without leaking an uncaught error', async () => {
    const resolveImages = vi.fn().mockRejectedValue(new Error('network down'));
    const runtime = new WebBrowsingExecutionRuntime({ resolveImages, searchService });

    const result = await runtime.fetchSingleImage({ url: 'https://example.com/a.png' });

    expect(result.success).toBe(false);
    expect(result.content).toContain('failed: network down');
  });
});
