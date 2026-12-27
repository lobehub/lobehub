// @vitest-environment node
import {
  FETCH_IMAGES_BATCH_MAX_BASE64_BYTES,
  FETCH_IMAGES_BATCH_SKIPPED_ERROR,
} from '@lobechat/builtin-tool-web-browsing/executionRuntime';
import { SSRFBlockedError, type ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import { FileSource } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { webBrowsingRouter } from './webBrowsing';

const fetchMock = vi.hoisted(() => vi.fn<typeof ssrfSafeFetch>());
const uploadFromBuffer = vi.hoisted(() => vi.fn());
const businessFileUploadCheck = vi.hoisted(() => vi.fn());
const workspaceAuthHits = vi.hoisted(() => ({ roles: [] as string[] }));

vi.mock('@lobechat/ssrf-safe-fetch', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ssrfSafeFetch: fetchMock };
});
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return {
    requireWorkspaceRoleWhenScoped: (role: string) =>
      mod.trpc.middleware(async (opts: any) => {
        workspaceAuthHits.roles.push(role);
        return opts.next();
      }),
    wsCompatProcedure: mod.trpc.procedure.use(async (opts: any) => opts.next()),
  };
});
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(async () => ({})) }));
vi.mock('@/business/server/lambda-routers/file', () => ({ businessFileUploadCheck }));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return { uploadFromBuffer };
  }),
}));
vi.mock('@/server/services/toolExecution/serverRuntimes/resolveWorkspaceScope', () => ({
  resolveContentWorkspaceId: vi.fn().mockResolvedValue('ws_1'),
}));

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89,
]);
const pngOfSize = (size: number) => {
  const buffer = Buffer.alloc(size);
  buffer.set(PNG_BYTES.subarray(0, Math.min(size, PNG_BYTES.length)));
  return buffer;
};
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

const imageResponse = (bytes: Uint8Array, contentType: string, contentLength = bytes.byteLength) =>
  new Response(new Uint8Array(bytes), {
    headers: {
      'content-length': String(contentLength),
      'content-type': contentType,
    },
  });

describe('webBrowsingRouter.storeRemoteImages', () => {
  const caller = webBrowsingRouter.createCaller({
    userId: 'test-user',
    workspaceId: 'ws_1',
  } as any);

  let uploadCount = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    uploadCount = 0;
    workspaceAuthHits.roles = [];
    businessFileUploadCheck.mockResolvedValue(undefined);
    uploadFromBuffer.mockImplementation(
      async (
        _buffer: Buffer,
        _mediaType: string,
        pathname: string,
        beforeRecord?: (transaction?: undefined) => Promise<void>,
      ) => {
        await beforeRecord?.(undefined);
        uploadCount += 1;
        return {
          fileId: `file_${uploadCount}`,
          key: pathname,
          url: `https://app/f/file_${uploadCount}`,
        };
      },
    );
  });

  it('stores successful images as file URLs and isolates URL, size, format, SSRF, HTTP, and timeout failures', async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url === 'https://example.com/ok.png') {
        return imageResponse(PNG_BYTES, 'image/png');
      }
      if (url === 'https://example.com/large.png') {
        return imageResponse(PNG_BYTES, 'image/png', 5 * 1024 * 1024 + 1);
      }
      if (url === 'https://example.com/icon.svg') {
        return imageResponse(SVG_BYTES, 'image/png');
      }
      if (url === 'https://internal.example.com/private.png') {
        throw new SSRFBlockedError('SSRF blocked: private address');
      }
      if (url === 'https://example.com/slow.png') {
        const timeout = new Error('The operation was aborted due to timeout');
        timeout.name = 'TimeoutError';
        throw new Error('Fetch failed: timeout', { cause: timeout });
      }
      if (url === 'https://example.com/missing.png') {
        return new Response('missing', { status: 404 });
      }
      throw new Error(`Fetch failed: ${url}?token=secret`);
    });

    const { results } = await caller.storeRemoteImages({
      items: [
        { url: 'https://example.com/ok.png' },
        { url: 'https://example.com/large.png' },
        { url: 'https://example.com/icon.svg' },
        { url: 'https://internal.example.com/private.png' },
        { url: 'ftp://example.com/image.png' },
        { url: 'https://user:pass@example.com/image.png' },
        { url: 'https://example.com/missing.png' },
        { url: 'https://example.com/slow.png' },
        { url: 'https://example.com/failure.png' },
      ],
    });

    expect(results).toEqual([
      {
        bytes: Math.ceil(PNG_BYTES.byteLength / 3) * 4,
        fileId: 'file_1',
        mediaType: 'image/png',
        sourceUrl: 'https://example.com/ok.png',
        url: 'https://app/f/file_1',
      },
      {
        error: 'image exceeds the 5 MB size limit',
        sourceUrl: 'https://example.com/large.png',
        url: 'https://example.com/large.png',
      },
      {
        error: 'unsupported image format; only JPEG, PNG, WebP, and GIF are supported',
        sourceUrl: 'https://example.com/icon.svg',
        url: 'https://example.com/icon.svg',
      },
      {
        error: 'image URL is blocked by SSRF protection',
        sourceUrl: 'https://internal.example.com/private.png',
        url: 'https://internal.example.com/private.png',
      },
      {
        error: 'only http(s) image URLs are supported',
        sourceUrl: 'ftp://example.com/image.png',
        url: 'ftp://example.com/image.png',
      },
      {
        error: 'image URLs with embedded credentials are not supported',
        sourceUrl: 'https://user:pass@example.com/image.png',
        url: 'https://user:pass@example.com/image.png',
      },
      {
        error: 'failed to fetch image',
        sourceUrl: 'https://example.com/missing.png',
        url: 'https://example.com/missing.png',
      },
      {
        error: 'image download timed out after 15s',
        sourceUrl: 'https://example.com/slow.png',
        url: 'https://example.com/slow.png',
      },
      {
        error: 'failed to fetch image',
        sourceUrl: 'https://example.com/failure.png',
        url: 'https://example.com/failure.png',
      },
    ]);

    expect(JSON.stringify(results)).not.toContain('token=secret');
    expect(JSON.stringify(results)).not.toContain('base64');
    expect(uploadFromBuffer).toHaveBeenCalledTimes(1);
    const [buffer, mediaType, key, beforeRecord, options] = uploadFromBuffer.mock.calls[0];
    expect(buffer).toEqual(Buffer.from(PNG_BYTES));
    expect(mediaType).toBe('image/png');
    expect(key).toMatch(/^files\/test-user\/[\da-f-]{36}\/web-image\.png$/);
    expect(beforeRecord).toEqual(expect.any(Function));
    expect(options).toEqual({
      ref: { type: 'message' },
      source: FileSource.ToolResult,
      visibility: 'private',
    });

    const [calledUrl, init, ssrfOptions] = fetchMock.mock.calls.find(
      ([url]) => url === 'https://example.com/ok.png',
    )!;
    expect(calledUrl).toBe('https://example.com/ok.png');
    expect(init).toEqual({ signal: expect.any(AbortSignal) });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
    expect(ssrfOptions).toEqual({ maxContentLength: 5 * 1024 * 1024 + 1 });
  });

  it('stores client-read desktop data URLs and sniffs the real image format', async () => {
    const { results } = await caller.storeRemoteImages({
      items: [
        {
          dataUrl: `data:image/jpeg;base64,${Buffer.from(PNG_BYTES).toString('base64')}`,
          sourceUrl: 'http://127.0.0.1:33250/lobe-desktop-file/image.png',
        },
      ],
    });

    expect(results).toEqual([
      {
        bytes: Math.ceil(PNG_BYTES.byteLength / 3) * 4,
        fileId: 'file_1',
        mediaType: 'image/png',
        sourceUrl: 'http://127.0.0.1:33250/lobe-desktop-file/image.png',
        url: 'https://app/f/file_1',
      },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires member standing before storing images in a workspace', async () => {
    await caller.storeRemoteImages({
      items: [
        {
          dataUrl: `data:image/png;base64,${Buffer.from(PNG_BYTES).toString('base64')}`,
          sourceUrl: 'http://127.0.0.1/lobe-desktop-file/image.png',
        },
      ],
    });

    expect(workspaceAuthHits.roles).toEqual(['member']);
  });

  it('rejects invalid data URLs without uploading', async () => {
    const { results } = await caller.storeRemoteImages({
      items: [
        { dataUrl: 'data:text/plain;base64,QQ==', sourceUrl: 'http://127.0.0.1/a' },
        { dataUrl: 'data:image/png;base64,@@@', sourceUrl: 'http://127.0.0.1/b' },
      ],
    });

    expect(results).toEqual([
      {
        error: 'only image data URLs are supported',
        sourceUrl: 'http://127.0.0.1/a',
        url: 'http://127.0.0.1/a',
      },
      {
        error: 'invalid base64 image data',
        sourceUrl: 'http://127.0.0.1/b',
        url: 'http://127.0.0.1/b',
      },
    ]);
    expect(uploadFromBuffer).not.toHaveBeenCalled();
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

    const { results } = await caller.storeRemoteImages({
      items: Array.from({ length: 6 }, (_, index) => ({
        url: `https://example.com/${index}.png`,
      })),
    });

    expect(results).toHaveLength(6);
    expect(results.every((result) => !result.error)).toBe(true);
    expect(maxInFlight).toBe(4);
    expect(uploadFromBuffer).toHaveBeenCalledTimes(6);
  });

  it('skips uploads that would exceed the 16 MiB base64 batch budget', async () => {
    const threeMb = pngOfSize(3 * 1024 * 1024);
    fetchMock.mockImplementation(async () => imageResponse(threeMb, 'image/png'));

    const { results } = await caller.storeRemoteImages({
      items: Array.from({ length: 6 }, (_, index) => ({
        url: `https://example.com/${index}.png`,
      })),
    });

    const skipped = results.filter((result) => result.error === FETCH_IMAGES_BATCH_SKIPPED_ERROR);
    const stored = results.filter((result) => !result.error);

    expect(skipped).toHaveLength(2);
    expect(stored).toHaveLength(4);
    expect(uploadFromBuffer).toHaveBeenCalledTimes(4);
    expect(stored.reduce((total, result) => total + (result.bytes ?? 0), 0)).toBeLessThanOrEqual(
      FETCH_IMAGES_BATCH_MAX_BASE64_BYTES,
    );
  });

  it('applies the batch budget in input order when later downloads finish first', async () => {
    const oneMb = pngOfSize(1024 * 1024);
    const threeMb = pngOfSize(3 * 1024 * 1024);
    let releaseSlowDownload: (() => void) | undefined;
    const slowDownload = new Promise<void>((resolve) => {
      releaseSlowDownload = resolve;
    });

    fetchMock.mockImplementation(async (url) => {
      if (url === 'https://example.com/0.png') {
        await slowDownload;
        return imageResponse(oneMb, 'image/png');
      }
      if (url === 'https://example.com/4.png') {
        setTimeout(() => releaseSlowDownload?.(), 20);
      }
      return imageResponse(threeMb, 'image/png');
    });

    const { results } = await caller.storeRemoteImages({
      items: Array.from({ length: 5 }, (_, index) => ({
        url: `https://example.com/${index}.png`,
      })),
    });

    expect(results.slice(0, 4).every((result) => !result.error)).toBe(true);
    expect(results[0]).toMatchObject({
      fileId: 'file_1',
      sourceUrl: 'https://example.com/0.png',
    });
    expect(results[4]).toEqual({
      error: FETCH_IMAGES_BATCH_SKIPPED_ERROR,
      sourceUrl: 'https://example.com/4.png',
      url: 'https://example.com/4.png',
    });
  });

  it('rejects more than 12 items at the input boundary', async () => {
    await expect(
      caller.storeRemoteImages({
        items: Array.from({ length: 13 }, (_, index) => ({
          url: `https://example.com/${index}.png`,
        })),
      }),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated callers before storing files', async () => {
    const anonymous = webBrowsingRouter.createCaller({} as any);

    await expect(
      anonymous.storeRemoteImages({ items: [{ url: 'https://example.com/a.png' }] }),
    ).rejects.toThrow();
    expect(uploadFromBuffer).not.toHaveBeenCalled();
  });
});
