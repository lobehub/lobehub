// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createWebImageResolver,
  MAX_WEB_IMAGE_BYTES,
  sniffImageMediaType,
  webImageKey,
} from './storeWebImages';

const uploadFromBuffer = vi.hoisted(() => vi.fn());
const fetchMock = vi.hoisted(() => vi.fn());
const businessFileUploadCheck = vi.hoisted(() => vi.fn());

vi.mock('@lobechat/ssrf-safe-fetch', () => ({ ssrfSafeFetch: fetchMock }));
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

  it('accepts an octet-stream image response and returns an inline data URL without storage', async () => {
    fetchMock.mockResolvedValue(imageResponse(png, 'application/octet-stream'));
    const resolve = createWebImageResolver({});

    const [result] = await resolve(['https://images.example.com/a.png']);

    expect(result).toMatchObject({
      mediaType: 'image/png',
      sourceUrl: 'https://images.example.com/a.png',
    });
    expect(result.bytes).toBe(Math.ceil(png.length / 3) * 4);
    expect(result.url).toMatch(/^data:image\/png;base64,/);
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
    });
    expect(uploadFromBuffer).toHaveBeenCalledTimes(2);
  });

  it('rejects unsupported formats and oversized images', async () => {
    fetchMock.mockResolvedValueOnce(imageResponse(svg, 'image/png'));
    const resolve = createWebImageResolver({});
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
    const resolve = createWebImageResolver({});

    const results = await resolve([
      'https://images.example.com/missing.png',
      'https://images.example.com/ok.webp',
    ]);

    expect(results).toEqual([
      { error: 'HTTP 404', sourceUrl: 'https://images.example.com/missing.png' },
      {
        bytes: Math.ceil(webp.length / 3) * 4,
        mediaType: 'image/webp',
        sourceUrl: 'https://images.example.com/ok.webp',
        url: expect.stringMatching(/^data:image\/webp;base64,/),
      },
    ]);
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
