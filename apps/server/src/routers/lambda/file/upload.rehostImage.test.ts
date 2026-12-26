// @vitest-environment node
import type * as SsrfSafeFetch from '@lobechat/ssrf-safe-fetch';
import { SSRFBlockedError, ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_REMOTE_IMAGE_BYTES } from '@/server/services/file/downloadRemoteImage';

import { uploadRouter } from './upload';

const mocks = vi.hoisted(() => ({ uploadFromBuffer: vi.fn() }));

vi.mock('@lobechat/ssrf-safe-fetch', async (importOriginal) => ({
  ...(await importOriginal<typeof SsrfSafeFetch>()),
  ssrfSafeFetch: vi.fn(),
}));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(() => ({})) }));
vi.mock('@/business/server/lambda-routers/file', () => ({ businessFileUploadCheck: vi.fn() }));
vi.mock('@/database/models/asyncTask', () => ({ AsyncTaskModel: vi.fn() }));
vi.mock('@/database/models/chunk', () => ({ ChunkModel: vi.fn() }));
vi.mock('@/database/models/document', () => ({ DocumentModel: vi.fn() }));
vi.mock('@/database/models/file', () => ({ FileModel: vi.fn() }));
vi.mock('@/database/models/knowledgeBase', () => ({ KnowledgeBaseModel: vi.fn() }));
vi.mock('@/database/repositories/knowledge', () => ({ KnowledgeRepo: vi.fn() }));
vi.mock('@/server/services/document', () => ({ DocumentService: vi.fn() }));
vi.mock('@/server/services/fileUpload', () => ({ FileUploadService: vi.fn() }));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { uploadFromBuffer: mocks.uploadFromBuffer };
  }),
}));

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);

/** The shape `ssrfSafeFetch` gives a failure of node-fetch: `Fetch failed: …` around the cause. */
const fetchFailed = (cause: Error & { code?: string; type?: string }) =>
  new Error(`Fetch failed: ${cause.message}`, { cause });

const namedError = (name: string, message: string, fields: Record<string, string> = {}) =>
  Object.assign(new Error(message), { name, ...fields });

const caller = () =>
  uploadRouter.createCaller({ userId: 'user-1' } as Parameters<
    typeof uploadRouter.createCaller
  >[0]);

const rehost = (url = 'https://example.com/image.png') => caller().rehostImage({ url });

/**
 * The image URL comes from the caller (a pasted page), so a URL the SSRF policy refuses, a host
 * that cannot be reached in time, or an image over the size limit is the caller's problem (4xx).
 * Our own storage failing after the download stays a server fault (500).
 */
describe('uploadRouter.rehostImage error codes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.uploadFromBuffer.mockResolvedValue({ fileId: 'image-id', url: 'https://x/f/image-id' });
  });

  it('answers BAD_REQUEST for a URL scheme the downloader refuses', async () => {
    await expect(rehost('ftp://example.com/image.png')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Invalid image URL',
    });
    expect(ssrfSafeFetch).not.toHaveBeenCalled();
  });

  it('answers BAD_REQUEST for an address the SSRF policy blocks', async () => {
    vi.mocked(ssrfSafeFetch).mockRejectedValue(
      new SSRFBlockedError('SSRF blocked: DNS lookup 127.0.0.1 is not allowed'),
    );

    await expect(rehost('http://127.0.0.1/image.png')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(mocks.uploadFromBuffer).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a host that does not resolve',
      namedError('FetchError', 'getaddrinfo ENOTFOUND nowhere.invalid', {
        code: 'ENOTFOUND',
        type: 'system',
      }),
    ],
    [
      'a host that refuses the connection',
      namedError('FetchError', 'connect ECONNREFUSED', { code: 'ECONNREFUSED', type: 'system' }),
    ],
    ['a host that does not answer in time', namedError('AbortError', 'The operation was aborted.')],
  ])('answers BAD_REQUEST for %s', async (_label, cause) => {
    vi.mocked(ssrfSafeFetch).mockRejectedValue(fetchFailed(cause));

    await expect(rehost()).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.uploadFromBuffer).not.toHaveBeenCalled();
  });

  it('answers BAD_REQUEST when the host drops the connection mid-body', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.error(fetchFailed(namedError('AbortError', 'The operation was aborted.')));
      },
    });
    vi.mocked(ssrfSafeFetch).mockResolvedValue(new Response(body));

    await expect(rehost()).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('answers PAYLOAD_TOO_LARGE for an image over the download limit', async () => {
    vi.mocked(ssrfSafeFetch).mockResolvedValue(
      new Response(png, { headers: { 'content-length': String(MAX_REMOTE_IMAGE_BYTES + 1) } }),
    );

    await expect(rehost()).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(mocks.uploadFromBuffer).not.toHaveBeenCalled();
  });

  it('keeps an unknown fetch failure a server error', async () => {
    vi.mocked(ssrfSafeFetch).mockRejectedValue(new Error('Fetch failed: agent misconfigured'));

    await expect(rehost()).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
  });

  it('keeps a storage upload failure a server error', async () => {
    vi.mocked(ssrfSafeFetch).mockResolvedValue(new Response(png));
    mocks.uploadFromBuffer.mockRejectedValue(new Error('S3 PutObject failed'));

    await expect(rehost()).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
  });

  it('rehosts a reachable image', async () => {
    vi.mocked(ssrfSafeFetch).mockResolvedValue(new Response(png));

    await expect(rehost()).resolves.toEqual({ fileId: 'image-id', url: 'https://x/f/image-id' });
  });
});
