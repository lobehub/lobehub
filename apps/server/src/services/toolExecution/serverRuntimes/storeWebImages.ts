import { createHash } from 'node:crypto';

import type {
  FetchImageResultItem,
  ResolveImages,
} from '@lobechat/builtin-tool-web-browsing/executionRuntime';
import type { LobeChatDatabase } from '@lobechat/database';
import { ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import { FileSource } from '@lobechat/types';
import { readBlobWithLimit } from '@lobechat/utils/imageToBase64';

import { businessFileUploadCheck } from '@/business/server/lambda-routers/file';
import type { Transaction } from '@/database/type';
import { FileService } from '@/server/services/file';

import { resolveContentWorkspaceId } from './resolveWorkspaceScope';

export const MAX_WEB_IMAGE_BYTES = 5 * 1024 * 1024;
export const WEB_IMAGE_FETCH_TIMEOUT_MS = 15_000;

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
 * Content-addressed object key. Hashing the image bytes instead of the source
 * URL keeps query-distinguished thumbnails from overwriting each other and
 * never leaks URL tokens into storage keys.
 */
export const webImageKey = (
  buffer: Buffer,
  mediaType: SupportedImageMediaType,
  now = new Date(),
): string => {
  const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 16);
  const date = now.toISOString().slice(0, 10);

  return `files/${date}/web-image-${hash}.${MEDIA_TYPE_EXT[mediaType]}`;
};

const downloadImage = async (
  url: string,
): Promise<{ buffer: Buffer; mediaType: SupportedImageMediaType }> => {
  const response = await ssrfSafeFetch(
    url,
    { signal: AbortSignal.timeout(WEB_IMAGE_FETCH_TIMEOUT_MS) },
    { maxContentLength: MAX_WEB_IMAGE_BYTES + 1 },
  );

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${response.status}`);
  }

  const blob = await readBlobWithLimit(response, MAX_WEB_IMAGE_BYTES, 'storeWebImages');
  const buffer = Buffer.from(await blob.arrayBuffer());
  if (buffer.length === 0) throw new Error('empty image response');

  const mediaType = sniffImageMediaType(buffer);
  if (!mediaType) {
    throw new Error('unsupported image format (only JPEG, PNG, WebP, and GIF are supported)');
  }

  return { buffer, mediaType };
};

export interface WebImageStoreContext {
  agentId?: string;
  agentShareVisitor?: unknown;
  serverDB?: LobeChatDatabase;
  userId?: string;
  workspaceId?: string;
}

export const createWebImageResolver = (context: WebImageStoreContext): ResolveImages => {
  return async (urls) => {
    const results: FetchImageResultItem[] = [];

    for (const sourceUrl of urls) {
      try {
        if (context.agentShareVisitor) {
          throw new Error('image fetching is unavailable for share visitors');
        }

        const { buffer, mediaType } = await downloadImage(sourceUrl);

        if (context.serverDB && context.userId) {
          const workspaceId = await resolveContentWorkspaceId({
            agentId: context.agentId,
            serverDB: context.serverDB,
            workspaceId: context.workspaceId,
          });
          const fileService = new FileService(context.serverDB, context.userId, workspaceId);
          const pathname = webImageKey(buffer, mediaType);
          const quotaCheck = (transaction?: Transaction) =>
            businessFileUploadCheck({
              actualSize: buffer.length,
              inputSize: buffer.length,
              transaction,
              url: pathname,
              userId: context.userId!,
              workspaceId,
            });
          await quotaCheck();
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

          results.push({ fileId, mediaType, sourceUrl, url });
        } else {
          results.push({
            mediaType,
            sourceUrl,
            url: `data:${mediaType};base64,${buffer.toString('base64')}`,
          });
        }
      } catch (error) {
        results.push({
          error: (error as Error)?.message || 'failed to fetch image',
          sourceUrl,
        });
      }
    }

    return results;
  };
};
