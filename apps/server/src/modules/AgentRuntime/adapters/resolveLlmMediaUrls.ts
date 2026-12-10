import type { LobeChatDatabase } from '@lobechat/database';
import debug from 'debug';
import pMap from 'p-map';

import { appEnv } from '@/envs/app';
import { resolveEnterpriseContentScopes } from '@/server/services/enterpriseKnowledge/contentAccess';
import { FileService } from '@/server/services/file';

const log = debug('lobe-server:agent-runtime:resolve-llm-media-urls');

/**
 * Multimodal content part types that carry a fetchable file URL, mapped to the key that
 * holds `{ url }`. These are every URL-bearing part the context engine emits
 * (`MessageContentProcessor` builds them from `imageList` / `videoList` / `audioList`).
 */
const MEDIA_PART_URL_KEYS = {
  audio_url: 'audio_url',
  image_url: 'image_url',
  video_url: 'video_url',
} as const;

type MediaPartType = keyof typeof MEDIA_PART_URL_KEYS;

type MediaUrlPart = {
  [K in MediaPartType]?: { url?: string; [key: string]: unknown };
} & { type?: string };

export interface ResolveLlmMediaUrlsDeps {
  serverDB?: LobeChatDatabase;
  userId?: string;
}

const FILE_PROXY_PATH_PATTERN = /^\/f\/([^/]+)$/;

const isMediaPartType = (type: unknown): type is MediaPartType =>
  typeof type === 'string' && Object.hasOwn(MEDIA_PART_URL_KEYS, type);

/** Return the media URL of a multimodal part, or `undefined` for non-media parts. */
const getMediaPartUrl = (part: MediaUrlPart | undefined): string | undefined => {
  if (!part || !isMediaPartType(part.type)) return undefined;
  const url = part[MEDIA_PART_URL_KEYS[part.type]]?.url;
  return typeof url === 'string' ? url : undefined;
};

/**
 * Extract the file ID when `url` points at this deployment's `/f/:id` file proxy.
 * External hosts, share links (`/f/share/:id`), query strings, and `data:` URIs are ignored.
 */
export const extractFileProxyId = (
  url: string,
  appUrl: string = appEnv.APP_URL,
): string | undefined => {
  if (!url || !appUrl) return undefined;

  try {
    const target = new URL(url);
    const origin = new URL(appUrl).origin;
    if (target.origin !== origin || target.search || target.hash) return undefined;

    const match = FILE_PROXY_PATH_PATTERN.exec(target.pathname);
    return match?.[1];
  } catch {
    return undefined;
  }
};

/**
 * Unwrap `/f/:id` proxy URLs inside outgoing multimodal `image_url`, `video_url`, and
 * `audio_url` parts into direct storage URLs (`FileService.getFullFileUrl`, cached pre-signed
 * URLs when storage is private).
 *
 * Why: `<files_info>` text stays on `/f/:id` so prompt prefixes remain byte-stable across
 * steps (#24541), whereas `/f/:id` responds with a 302 redirect that strict upstream media
 * fetchers reject with 400. Rewriting only media parts preserves compatibility with those
 * providers without base64 payload inflation or proxying bytes through the app server.
 *
 * Enterprise-governed files are never unwrapped: `/f/[id]` gates them behind authenticated
 * `resolveManagedContentReader` checks, so converting them into unauthenticated pre-signed
 * URLs would bypass credential-scope and OIDC-purpose restrictions.
 */
export const resolveLlmMediaUrls = async <T extends { content?: unknown }>(
  messages: T[],
  deps: ResolveLlmMediaUrlsDeps,
): Promise<T[]> => {
  if (!deps.serverDB || !deps.userId || messages.length === 0) return messages;

  const proxyUrlToFileId = new Map<string, string>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content as MediaUrlPart[]) {
      const url = getMediaPartUrl(part);
      if (!url) continue;
      const fileId = extractFileProxyId(url);
      if (fileId) proxyUrlToFileId.set(url, fileId);
    }
  }

  if (proxyUrlToFileId.size === 0) return messages;

  const { serverDB, userId } = deps;
  const uniqueFileIds = [...new Set(proxyUrlToFileId.values())];

  // Batch the enterprise-scope check in one round trip; only fall back to per-file checks
  // if the batch rejects (e.g. one revoked enterprise file mixed with ordinary media).
  let batchScopes: Map<string, string> | undefined;
  try {
    batchScopes = await resolveEnterpriseContentScopes({ serverDB, userId }, uniqueFileIds);
  } catch (error) {
    log(
      'batched enterprise scope lookup failed for %d files, falling back to per-file checks: %O',
      uniqueFileIds.length,
      error,
    );
  }

  const fileService = new FileService(serverDB, userId);
  const resolvedUrls = new Map<string, string>();

  await pMap(
    [...proxyUrlToFileId.entries()],
    async ([proxyUrl, fileId]) => {
      try {
        const scopes =
          batchScopes ?? (await resolveEnterpriseContentScopes({ serverDB, userId }, [fileId]));
        if (scopes.has(fileId)) {
          log('skipping enterprise-managed file %s to preserve /f/:id reader gate', fileId);
          return;
        }

        const directUrl = await fileService.getFullFileUrl(proxyUrl);
        if (directUrl && directUrl !== proxyUrl) {
          resolvedUrls.set(proxyUrl, directUrl);
        }
      } catch (error) {
        log('failed to unwrap proxy media %s, keeping original URL: %O', fileId, error);
      }
    },
    { concurrency: 5 },
  );

  if (resolvedUrls.size === 0) return messages;

  return messages.map((message) => {
    if (!Array.isArray(message.content)) return message;

    let changed = false;
    const nextContent = (message.content as MediaUrlPart[]).map((part) => {
      const url = getMediaPartUrl(part);
      const directUrl = url ? resolvedUrls.get(url) : undefined;
      if (!directUrl || !isMediaPartType(part.type)) return part;

      const key = MEDIA_PART_URL_KEYS[part.type];
      changed = true;
      return {
        ...part,
        [key]: {
          ...part[key],
          url: directUrl,
        },
      };
    });

    return changed ? { ...message, content: nextContent } : message;
  });
};
