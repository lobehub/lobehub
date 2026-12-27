// @vitest-environment node
import {
  FETCH_IMAGES_BATCH_MAX_BASE64_BYTES,
  FETCH_IMAGES_BATCH_SKIPPED_ERROR,
} from '@lobechat/builtin-tool-web-browsing/executionRuntime';
import { FileSource } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createWebImageResolver,
  decodeWebImageDataUrl,
  downloadImage,
  isImageDownloadTimeout,
  MAX_WEB_IMAGE_BYTES,
  sniffImageMediaType,
  storeWebImageBuffer,
  storeWebImageBuffers,
  webImageKey,
} from './storeWebImages';

const uploadFromBuffer = vi.hoisted(() => vi.fn());
const fetchMock = vi.hoisted(() => vi.fn());
const businessFileUploadCheck = vi.hoisted(() => vi.fn());

vi.mock('@lobechat/ssrf-safe-fetch', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ssrfSafeFetch: fetchMock };
});
vi.mock('@/business/server/lambda-routers/file', () => ({ businessFileUploadCheck }));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return { uploadFromBuffer };
  }),
}));
vi.mock('./resolveWorkspaceScope', () => ({
  resolveContentWorkspaceId: vi.fn().mockResolvedValue('ws_1'),
}));

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
const png = Buffer.concat([PNG_MAGIC, Buffer.alloc(16)]);
const webp = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.alloc(4),
  Buffer.from('WEBP'),
  Buffer.alloc(8),
]);
const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(16)]);
const html = Buffer.from('<!doctype html><html><body>error</body></html>');
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const pngOfSize = (size: number) =>
  Buffer.concat([PNG_MAGIC, Buffer.alloc(Math.max(0, size - PNG_MAGIC.length))]);

const imageResponse = (buffer: Buffer, contentType = 'image/png', contentLength?: number) =>
  new Response(new Uint8Array(buffer), {
    headers: {
      'content-length': String(contentLength ?? buffer.length),
      'content-type': contentType,
    },
  });

describe('sniffImageMediaType', () => {
  it('recognizes supported image formats by magic bytes', () => {
    expect(sniffImageMediaType(jpeg)).toBe('image/jpeg');
    expect(sniffImageMediaType(png)).toBe('image/png');
    expect(sniffImageMediaType(webp)).toBe('image/webp');
    expect(sniffImageMediaType(gif)).toBe('image/gif');
  });

  it('rejects HTML, SVG, and empty buffers', () => {
    expect(sniffImageMediaType(html)).toBeUndefined();
    expect(sniffImageMediaType(svg)).toBeUndefined();
    expect(sniffImageMediaType(Buffer.alloc(0))).toBeUndefined();
  });
});

describe('webImageKey', () => {
  it('creates a unique key scoped to the uploading user', () => {
    const keyA = webImageKey('user_1', 'image/png');
    const keyB = webImageKey('user_1', 'image/png');
    const otherUserKey = webImageKey('user_2', 'image/png');

    expect(keyA).toMatch(/^files\/user_1\/[\da-f-]{36}\/web-image\.png$/);
    expect(keyA).not.toBe(keyB);
    expect(otherUserKey).toMatch(/^files\/user_2\/[\da-f-]{36}\/web-image\.png$/);
  });
});

describe('downloadImage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects HTTP failures and HTML masquerading as an image', async () => {
    fetchMock.mockResolvedValueOnce(new Response('missing', { status: 404 }));
    await expect(downloadImage('https://images.example.com/missing.png')).rejects.toThrow(
      'HTTP 404',
    );

    fetchMock.mockResolvedValueOnce(imageResponse(html, 'image/png'));
    await expect(downloadImage('https://images.example.com/fake.png')).rejects.toThrow(
      'unsupported image format',
    );
  });

  it('validates protocol and credentials before fetching', async () => {
    await expect(downloadImage('ftp://images.example.com/a.png')).rejects.toThrow(
      'only http(s) image URLs are supported',
    );
    await expect(downloadImage('https://user:pass@images.example.com/a.png')).rejects.toThrow(
      'embedded credentials',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('detects wrapped timeouts through the error cause chain', () => {
    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    const wrapped = new Error('Fetch failed: timeout', { cause: timeout });

    expect(isImageDownloadTimeout(wrapped)).toBe(true);
    expect(isImageDownloadTimeout(new Error('different failure'))).toBe(false);
  });
});

describe('decodeWebImageDataUrl', () => {
  it('decodes a base64 image data URL and sniffs magic bytes', () => {
    const decoded = decodeWebImageDataUrl(`data:image/jpeg;base64,${png.toString('base64')}`);

    expect(decoded.mediaType).toBe('image/png');
    expect(decoded.buffer.equals(png)).toBe(true);
  });

  it('rejects non-image, non-base64, invalid base64, and oversized payloads', () => {
    expect(() => decodeWebImageDataUrl('data:text/plain;base64,QQ==')).toThrow(
      'only image data URLs are supported',
    );
    expect(() => decodeWebImageDataUrl('data:image/png,not-base64')).toThrow(
      'image data URL must be base64-encoded',
    );
    expect(() => decodeWebImageDataUrl('data:image/png;base64,@@@')).toThrow(
      'invalid base64 image data',
    );

    const oversized = pngOfSize(MAX_WEB_IMAGE_BYTES + 1);
    expect(() =>
      decodeWebImageDataUrl(`data:image/png;base64,${oversized.toString('base64')}`),
    ).toThrow('download limit');
  });
});

describe('storeWebImageBuffer', () => {
  beforeEach(() => {
    businessFileUploadCheck.mockResolvedValue(undefined);
    uploadFromBuffer.mockImplementation(
      async (
        _buffer: Buffer,
        _mediaType: string,
        pathname: string,
        beforeRecord?: (transaction?: undefined) => Promise<void>,
      ) => {
        await beforeRecord?.(undefined);
        return { fileId: 'file_1', key: pathname, url: 'https://app/f/file_1' };
      },
    );
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('stores a validated buffer and reports its base64 byte estimate', async () => {
    const result = await storeWebImageBuffer(png, {
      serverDB: {} as any,
      userId: 'user_1',
    });

    expect(result).toEqual({
      bytes: Math.ceil(png.length / 3) * 4,
      fileId: 'file_1',
      mediaType: 'image/png',
      url: 'https://app/f/file_1',
    });
  });

  it('does not upload buffers that would exceed the 16 MiB batch budget', async () => {
    const threeMb = pngOfSize(3 * 1024 * 1024);
    const inputs = Array.from({ length: 5 }, (_, index) => ({
      buffer: threeMb,
      sourceUrl: `https://images.example.com/${index}.png`,
    }));

    const results = await storeWebImageBuffers(inputs, {
      serverDB: {} as any,
      userId: 'user_1',
    });

    expect(uploadFromBuffer).toHaveBeenCalledTimes(4);
    expect(results[4]).toEqual({
      error: FETCH_IMAGES_BATCH_SKIPPED_ERROR,
      sourceUrl: 'https://images.example.com/4.png',
      url: 'https://images.example.com/4.png',
    });
  });
});

describe('createWebImageResolver', () => {
  beforeEach(() => {
    businessFileUploadCheck.mockResolvedValue(undefined);
    uploadFromBuffer.mockImplementation(
      async (
        _buffer: Buffer,
        _mediaType: string,
        pathname: string,
        beforeRecord?: (transaction?: undefined) => Promise<void>,
      ) => {
        await beforeRecord?.(undefined);
        return { fileId: 'file_1', key: pathname, url: 'https://app/f/file_1' };
      },
    );
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('never falls back to an inline data URL when storage is unavailable', async () => {
    const resolve = createWebImageResolver({});

    const [result] = await resolve(['https://images.example.com/a.png']);

    expect(result).toEqual({
      error: 'image storage is unavailable; sign in to fetch images',
      sourceUrl: 'https://images.example.com/a.png',
      url: 'https://images.example.com/a.png',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts an octet-stream response when the magic bytes are a supported image', async () => {
    fetchMock.mockResolvedValue(imageResponse(png, 'application/octet-stream'));
    const resolve = createWebImageResolver({ serverDB: {} as any, userId: 'user_1' });

    const [result] = await resolve(['https://images.example.com/a.png']);

    expect(result).toEqual({
      bytes: Math.ceil(png.length / 3) * 4,
      fileId: 'file_1',
      mediaType: 'image/png',
      sourceUrl: 'https://images.example.com/a.png',
      url: 'https://app/f/file_1',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://images.example.com/a.png',
      { signal: expect.any(AbortSignal) },
      { maxContentLength: MAX_WEB_IMAGE_BYTES + 1 },
    );
  });

  it('uploads with a unique key and quota check when a database user exists', async () => {
    fetchMock.mockResolvedValue(imageResponse(jpeg, 'image/jpeg'));
    const resolve = createWebImageResolver({ serverDB: {} as any, userId: 'user_1' });

    const [result] = await resolve(['https://images.example.com/a.jpg?token=secret']);

    expect(result).toEqual({
      bytes: Math.ceil(jpeg.length / 3) * 4,
      fileId: 'file_1',
      mediaType: 'image/jpeg',
      sourceUrl: 'https://images.example.com/a.jpg?token=secret',
      url: 'https://app/f/file_1',
    });
    const [, mediaType, key, beforeRecord, options] = uploadFromBuffer.mock.calls[0];
    expect(mediaType).toBe('image/jpeg');
    expect(key).toMatch(/^files\/user_1\/[\da-f-]{36}\/web-image\.jpg$/);
    expect(key).not.toContain('token');
    expect(beforeRecord).toEqual(expect.any(Function));
    expect(options).toEqual({
      ref: { type: 'message' },
      source: FileSource.ToolResult,
      visibility: 'private',
    });
    expect(businessFileUploadCheck).toHaveBeenCalledWith({
      actualSize: jpeg.length,
      inputSize: jpeg.length,
      transaction: undefined,
      url: key,
      userId: 'user_1',
      workspaceId: 'ws_1',
    });
  });

  it('rolls back only the failed upload when the same bytes are uploaded twice', async () => {
    fetchMock.mockImplementation(async () => imageResponse(png, 'image/png'));
    const storedObjects = new Map<string, Buffer>();
    let uploadCount = 0;
    uploadFromBuffer.mockImplementation(
      async (
        buffer: Buffer,
        _mediaType: string,
        pathname: string,
        beforeRecord?: (transaction?: undefined) => Promise<void>,
      ) => {
        uploadCount += 1;
        const currentUpload = uploadCount;
        storedObjects.set(pathname, buffer);
        try {
          await beforeRecord?.(undefined);
          if (currentUpload === 2) throw new Error('record write failed');
        } catch (error) {
          storedObjects.delete(pathname);
          throw error;
        }
        return {
          fileId: `file_${currentUpload}`,
          key: pathname,
          url: `https://app/f/file_${currentUpload}`,
        };
      },
    );
    const resolve = createWebImageResolver({ serverDB: {} as any, userId: 'user_1' });

    const results = await resolve([
      'https://images.example.com/same.png',
      'https://images.example.com/same.png',
    ]);

    const [firstKey, secondKey] = uploadFromBuffer.mock.calls.map((call) => call[2]);
    expect(firstKey).not.toBe(secondKey);
    expect(storedObjects.has(firstKey)).toBe(true);
    expect(storedObjects.has(secondKey)).toBe(false);
    expect(businessFileUploadCheck).toHaveBeenCalledTimes(2);
    expect(results[0]).toMatchObject({
      fileId: 'file_1',
      url: 'https://app/f/file_1',
    });
    expect(results[1]).toEqual({
      error: 'record write failed',
      sourceUrl: 'https://images.example.com/same.png',
      url: 'https://images.example.com/same.png',
    });
  });

  it('records a quota failure as that image only failing', async () => {
    fetchMock.mockResolvedValueOnce(imageResponse(png)).mockResolvedValueOnce(imageResponse(webp));
    businessFileUploadCheck
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('quota exceeded'));
    const resolve = createWebImageResolver({ serverDB: {} as any, userId: 'user_1' });

    const results = await resolve([
      'https://images.example.com/a.png',
      'https://images.example.com/b.webp',
    ]);

    expect(results[0].fileId).toBe('file_1');
    expect(results[1]).toEqual({
      error: 'quota exceeded',
      sourceUrl: 'https://images.example.com/b.webp',
      url: 'https://images.example.com/b.webp',
    });
    expect(uploadFromBuffer).toHaveBeenCalledTimes(2);
  });

  it('rejects unsupported formats and oversized images', async () => {
    fetchMock.mockResolvedValueOnce(imageResponse(svg, 'image/png'));
    const resolve = createWebImageResolver({ serverDB: {} as any, userId: 'user_1' });
    const [unsupported] = await resolve(['https://images.example.com/not-image']);
    expect(unsupported.error).toContain('unsupported image format');

    fetchMock.mockResolvedValueOnce(imageResponse(png, 'image/png', MAX_WEB_IMAGE_BYTES + 1));
    const [oversized] = await resolve(['https://images.example.com/large.png']);
    expect(oversized.error).toContain('download limit');
  });

  it('keeps partial results and reports HTTP failures without throwing', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('missing', { status: 404 }))
      .mockResolvedValueOnce(imageResponse(webp, 'image/webp'));
    const resolve = createWebImageResolver({ serverDB: {} as any, userId: 'user_1' });

    const results = await resolve([
      'https://images.example.com/missing.png',
      'https://images.example.com/ok.webp',
    ]);

    expect(results).toEqual([
      {
        error: 'HTTP 404',
        sourceUrl: 'https://images.example.com/missing.png',
        url: 'https://images.example.com/missing.png',
      },
      {
        bytes: Math.ceil(webp.length / 3) * 4,
        fileId: 'file_1',
        mediaType: 'image/webp',
        sourceUrl: 'https://images.example.com/ok.webp',
        url: 'https://app/f/file_1',
      },
    ]);
  });

  it('skips images before upload once the 16 MiB base64 batch budget would be exceeded', async () => {
    const threeMb = pngOfSize(3 * 1024 * 1024);
    fetchMock.mockImplementation(async () => imageResponse(threeMb, 'image/png'));
    const resolve = createWebImageResolver({ serverDB: {} as any, userId: 'user_1' });
    const urls = Array.from({ length: 6 }, (_, index) => `https://images.example.com/${index}.png`);

    const results = await resolve(urls);

    expect(results.slice(0, 4).every((result) => !result.error)).toBe(true);
    expect(results.slice(4)).toEqual(
      urls.slice(4).map((sourceUrl) => ({
        error: FETCH_IMAGES_BATCH_SKIPPED_ERROR,
        sourceUrl,
        url: sourceUrl,
      })),
    );
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(uploadFromBuffer).toHaveBeenCalledTimes(4);
    expect(
      results.slice(0, 4).reduce((total, result) => total + (result.bytes ?? 0), 0),
    ).toBeLessThanOrEqual(FETCH_IMAGES_BATCH_MAX_BASE64_BYTES);
  });

  it('refuses image fetching for share visitors', async () => {
    const resolve = createWebImageResolver({
      agentShareVisitor: { shareId: 'share_1' },
      serverDB: {} as any,
      userId: 'owner_1',
    });

    const [result] = await resolve(['https://images.example.com/a.png']);

    expect(result.error).toContain('unavailable for share visitors');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(uploadFromBuffer).not.toHaveBeenCalled();
  });
});
