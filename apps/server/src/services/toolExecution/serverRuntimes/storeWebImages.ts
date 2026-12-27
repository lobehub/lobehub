import { randomUUID } from 'node:crypto';

import {
  FETCH_IMAGES_BATCH_MAX_BASE64_BYTES,
  FETCH_IMAGES_BATCH_SKIPPED_ERROR,
  type FetchImageResultItem,
  type ResolveImages,
} from '@lobechat/builtin-tool-web-browsing/executionRuntime';
import type { LobeChatDatabase } from '@lobechat/database';
import { isSSRFBlockedError, ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import { FileSource } from '@lobechat/types';
import { readBlobWithLimit } from '@lobechat/utils/imageToBase64';

import { businessFileUploadCheck } from '@/business/server/lambda-routers/file';
import type { Transaction } from '@/database/type';
import { FileService } from '@/server/services/file';

import { resolveContentWorkspaceId } from './resolveWorkspaceScope';

export const MAX_WEB_IMAGE_BYTES = 5 * 1024 * 1024;
/** `<img>` data URL carrying a 5 MB image plus a small prefix allowance. */
export const MAX_WEB_IMAGE_DATA_URL_CHARS = Math.ceil(MAX_WEB_IMAGE_BYTES / 3) * 4 + 256;
export const WEB_IMAGE_FETCH_TIMEOUT_MS = 15_000;
export const WEB_IMAGE_STORE_CONCURRENCY = 4;

export type SupportedImageMediaType = 'image/gif' | 'image/jpeg' | 'image/png' | 'image/webp';

const MEDIA_TYPE_EXT: Record<SupportedImageMediaType, string> = {
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const sniffImageMediaType = (buffer: Buffer): SupportedImageMediaType | undefined => {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.length >= PNG_MAGIC.length && buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    return 'image/png';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'GIF8') {
    return 'image/gif';
  }
};

/**
 * Unique per-upload object key. Two uploads of the same bytes must never share
 * a pathname: if the second DB transaction fails, FileService rolls back by
 * deleting its uploaded object, which must not remove the first file's object.
 * Scoping by user also keeps objects isolated across users.
 */
export const webImageKey = (userId: string, mediaType: SupportedImageMediaType): string => {
  return `files/${userId}/${randomUUID()}/web-image.${MEDIA_TYPE_EXT[mediaType]}`;
};

const WEB_IMAGE_URL_ERROR_MESSAGES = new Set([
  'image data URL must be base64-encoded',
  'image URLs with embedded credentials are not supported',
  'invalid base64 image data',
  'invalid image URL',
  'only http(s) image URLs are supported',
  'only image data URLs are supported',
]);

export const validateWebImageUrl = (url: string): string | undefined => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'invalid image URL';
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'only http(s) image URLs are supported';
  }
  if (parsed.username || parsed.password) {
    return 'image URLs with embedded credentials are not supported';
  }
};

export const estimateWebImageBase64Bytes = (byteLength: number): number =>
  Math.ceil(byteLength / 3) * 4;

export const validateWebImageBuffer = (
  buffer: Buffer,
  maxBytes: number = MAX_WEB_IMAGE_BYTES,
): SupportedImageMediaType => {
  if (buffer.byteLength === 0) throw new Error('empty image response');
  if (buffer.byteLength > maxBytes) {
    throw new RangeError(`image exceeds the ${maxBytes}-byte download limit`);
  }

  const mediaType = sniffImageMediaType(buffer);
  if (!mediaType) {
    throw new Error('unsupported image format (only JPEG, PNG, WebP, and GIF are supported)');
  }

  return mediaType;
};

export interface DownloadWebImageOptions {
  maxBytes?: number;
  /** Names the caller in the large-allocation log. */
  op?: string;
  timeoutMs?: number;
}

export const downloadImage = async (
  url: string,
  {
    maxBytes = MAX_WEB_IMAGE_BYTES,
    op = 'storeWebImages',
    timeoutMs = WEB_IMAGE_FETCH_TIMEOUT_MS,
  }: DownloadWebImageOptions = {},
): Promise<{ buffer: Buffer; mediaType: SupportedImageMediaType }> => {
  const urlError = validateWebImageUrl(url);
  if (urlError) throw new Error(urlError);

  const response = await ssrfSafeFetch(
    url,
    { signal: AbortSignal.timeout(timeoutMs) },
    { maxContentLength: maxBytes + 1 },
  );

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${response.status}`);
  }

  const blob = await readBlobWithLimit(response, maxBytes, op);
  const buffer = Buffer.from(await blob.arrayBuffer());
  const mediaType = validateWebImageBuffer(buffer, maxBytes);

  return { buffer, mediaType };
};

const DATA_URL_BASE64_MARKER = ';base64,';

export const decodeWebImageDataUrl = (
  dataUrl: string,
): { buffer: Buffer; mediaType: SupportedImageMediaType } => {
  if (!dataUrl.startsWith('data:image/')) {
    throw new Error('only image data URLs are supported');
  }

  const markerIndex = dataUrl.indexOf(DATA_URL_BASE64_MARKER);
  if (markerIndex === -1) {
    throw new Error('image data URL must be base64-encoded');
  }

  const base64 = dataUrl.slice(markerIndex + DATA_URL_BASE64_MARKER.length);
  if (!/^[A-Za-z0-9+/=\s]+$/.test(base64)) {
    throw new Error('invalid base64 image data');
  }

  const buffer = Buffer.from(base64, 'base64');
  const mediaType = validateWebImageBuffer(buffer);

  return { buffer, mediaType };
};

/** Whether the error, or a wrapped `cause`, is an AbortSignal timeout. */
export const isImageDownloadTimeout = (error: unknown): boolean => {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const { name } = current as { name?: unknown };
    if (name === 'TimeoutError' || name === 'AbortError') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
};

/**
 * Per-image download failure text. Fetch errors never echo the request URL
 * (which can carry credentials or tokens) except for our own validation messages.
 */
export const describeWebImageFetchError = (error: unknown): string => {
  if (error instanceof RangeError) return error.message;
  if (isSSRFBlockedError(error)) return 'image URL is blocked by SSRF protection';
  if (isImageDownloadTimeout(error)) return 'image download timed out after 15s';

  if (error instanceof Error) {
    if (error.message.startsWith('unsupported image format')) return error.message;
    if (WEB_IMAGE_URL_ERROR_MESSAGES.has(error.message)) return error.message;
    if (/^HTTP \d+$/.test(error.message)) return error.message;
  }

  return 'failed to fetch image';
};

const storageErrorMessage = (error: unknown): string =>
  (error instanceof Error && error.message) || 'failed to store image';

export interface WebImageStoreContext {
  agentId?: string;
  agentShareVisitor?: unknown;
  serverDB?: LobeChatDatabase;
  userId?: string;
  workspaceId?: string;
}

export interface WebImageStorageContext {
  agentId?: string;
  serverDB: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

export interface StoredWebImage {
  /** Base64 payload length of the stored bytes, used for batch size budgeting. */
  bytes: number;
  fileId: string;
  mediaType: SupportedImageMediaType;
  url: string;
}

const createWebImageStore = async (
  context: WebImageStorageContext,
): Promise<(buffer: Buffer, mediaType: SupportedImageMediaType) => Promise<StoredWebImage>> => {
  const workspaceId = await resolveContentWorkspaceId({
    agentId: context.agentId,
    serverDB: context.serverDB,
    workspaceId: context.workspaceId,
  });
  const fileService = new FileService(context.serverDB, context.userId, workspaceId);

  return async (buffer, mediaType) => {
    const pathname = webImageKey(context.userId, mediaType);
    const quotaCheck = (transaction?: Transaction) =>
      businessFileUploadCheck({
        actualSize: buffer.length,
        inputSize: buffer.length,
        transaction,
        url: pathname,
        userId: context.userId,
        workspaceId,
      });
    const { fileId, url } = await fileService.uploadFromBuffer(
      buffer,
      mediaType,
      pathname,
      quotaCheck,
      {
        ref: { type: 'message' },
        source: FileSource.ToolResult,
        visibility: 'private',
      },
    );

    return {
      bytes: estimateWebImageBase64Bytes(buffer.byteLength),
      fileId,
      mediaType,
      url,
    };
  };
};

export const storeWebImageBuffer = async (
  buffer: Buffer,
  context: WebImageStorageContext,
): Promise<StoredWebImage> => {
  const mediaType = validateWebImageBuffer(buffer);
  const store = await createWebImageStore(context);
  return store(buffer, mediaType);
};

export const storeWebImageBuffers = async (
  images: Array<{ buffer: Buffer; sourceUrl: string }>,
  context: WebImageStorageContext,
): Promise<FetchImageResultItem[]> => {
  const store = await createWebImageStore(context);
  const results: FetchImageResultItem[] = [];
  let committedBase64Bytes = 0;
  let budgetExceeded = false;

  for (const { buffer, sourceUrl } of images) {
    if (budgetExceeded) {
      results.push({
        error: FETCH_IMAGES_BATCH_SKIPPED_ERROR,
        sourceUrl,
        url: sourceUrl,
      });
      continue;
    }

    let mediaType: SupportedImageMediaType;
    try {
      mediaType = validateWebImageBuffer(buffer);
    } catch (error) {
      results.push({ error: describeWebImageFetchError(error), sourceUrl, url: sourceUrl });
      continue;
    }

    const bytes = estimateWebImageBase64Bytes(buffer.byteLength);
    if (committedBase64Bytes + bytes > FETCH_IMAGES_BATCH_MAX_BASE64_BYTES) {
      budgetExceeded = true;
      results.push({
        error: FETCH_IMAGES_BATCH_SKIPPED_ERROR,
        sourceUrl,
        url: sourceUrl,
      });
      continue;
    }

    committedBase64Bytes += bytes;
    try {
      const stored = await store(buffer, mediaType);
      results.push({ ...stored, sourceUrl });
    } catch (error) {
      committedBase64Bytes -= bytes;
      results.push({ error: storageErrorMessage(error), sourceUrl, url: sourceUrl });
    }
  }

  return results;
};

export const createWebImageResolver = (context: WebImageStoreContext): ResolveImages => {
  return async (urls) => {
    if (context.agentShareVisitor) {
      return urls.map((sourceUrl) => ({
        error: 'image fetching is unavailable for share visitors',
        sourceUrl,
        url: sourceUrl,
      }));
    }
    if (!context.serverDB || !context.userId) {
      return urls.map((sourceUrl) => ({
        error: 'image storage is unavailable; sign in to fetch images',
        sourceUrl,
        url: sourceUrl,
      }));
    }

    const store = await createWebImageStore({
      agentId: context.agentId,
      serverDB: context.serverDB,
      userId: context.userId,
      workspaceId: context.workspaceId,
    });
    const results: FetchImageResultItem[] = [];
    let committedBase64Bytes = 0;
    let budgetExceeded = false;

    for (const sourceUrl of urls) {
      if (budgetExceeded) {
        results.push({
          error: FETCH_IMAGES_BATCH_SKIPPED_ERROR,
          sourceUrl,
          url: sourceUrl,
        });
        continue;
      }

      let buffer: Buffer;
      let mediaType: SupportedImageMediaType;
      try {
        ({ buffer, mediaType } = await downloadImage(sourceUrl));
      } catch (error) {
        results.push({
          error: describeWebImageFetchError(error),
          sourceUrl,
          url: sourceUrl,
        });
        continue;
      }

      const bytes = estimateWebImageBase64Bytes(buffer.byteLength);
      if (committedBase64Bytes + bytes > FETCH_IMAGES_BATCH_MAX_BASE64_BYTES) {
        budgetExceeded = true;
        results.push({
          error: FETCH_IMAGES_BATCH_SKIPPED_ERROR,
          sourceUrl,
          url: sourceUrl,
        });
        continue;
      }

      committedBase64Bytes += bytes;
      try {
        const stored = await store(buffer, mediaType);
        results.push({ ...stored, sourceUrl });
      } catch (error) {
        committedBase64Bytes -= bytes;
        results.push({ error: storageErrorMessage(error), sourceUrl, url: sourceUrl });
      }
    }

    return results;
  };
};
