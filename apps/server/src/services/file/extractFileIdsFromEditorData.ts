import { files } from '@lobechat/database/schemas';
import { and, inArray } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';
import { buildWorkspaceWhere } from '@/database/utils/workspace';

/**
 * Walks a serialized Lexical editor state, collects every URL referenced by
 * image / file nodes, and resolves them to fileIds.
 *
 * Two resolution paths because `getFileAccessUrl` returns different URL forms:
 *
 *   - **Prod / non-dev**: `${APP_URL}/f/{fileId}` proxy URL — fileId recovered
 *     by regex without touching the DB.
 *   - **Local dev** (and historical cloud data): pre-signed storage URLs whose
 *     path contains the file's S3 key. fileId recovered by querying `files`
 *     where `url` matches the key extracted from the URL pathname.
 *
 * Permissive about `status`: real-world editor nodes (cloud + historical data)
 * frequently omit the field, so we treat a missing `status` as uploaded.
 */

const FILE_PROXY_RE = /\/f\/([\w-]+)(?:[/?#]|$)/;
const IMAGE_NODE_TYPES = new Set(['image', 'block-image']);
const FILE_NODE_TYPE = 'file';

interface SerializedNode {
  children?: SerializedNode[];
  fileUrl?: string;
  src?: string;
  status?: string;
  type?: string;
}

interface SerializedEditorJson {
  root?: SerializedNode;
}

/**
 * Collect the `(src | fileUrl)` URLs of every uploaded image / file node.
 * Pure JSON tree walk — no IO.
 */
export function collectAttachmentUrlsFromEditorData(json: unknown): string[] {
  const root = (json as SerializedEditorJson | undefined)?.root;
  if (!root) return [];

  const urls: string[] = [];

  const urlFor = (node: SerializedNode): string | undefined => {
    const type = node.type;
    if (type && IMAGE_NODE_TYPES.has(type)) return node.src;
    if (type === FILE_NODE_TYPE) return node.fileUrl;
    return undefined;
  };

  const visit = (node: SerializedNode | undefined): void => {
    if (!node || typeof node !== 'object') return;

    const isUploaded = node.status === undefined || node.status === 'uploaded';
    const url = isUploaded ? urlFor(node) : undefined;
    if (url) urls.push(url);

    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child);
    }
  };

  visit(root);
  return urls;
}

/**
 * Best-effort: pull the S3 key out of a pre-signed URL's pathname. Returns
 * undefined when the URL is the proxy form (no key to extract).
 *
 * Example: `https://bucket.r2.cloudflarestorage.com/ppp/494360/abc.jpg?X-Amz-…`
 *          → `ppp/494360/abc.jpg`
 */
function extractStorageKeyFromUrl(url: string): string | undefined {
  try {
    const path = new URL(url).pathname.replace(/^\/+/, '');
    return path || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve file URLs (proxy `/f/{fileId}` form or pre-signed storage URLs) to
 * the fileIds of the caller's files, deduped, in the order the URLs come.
 * Storage URLs are looked up by key within the caller's user / workspace scope.
 *
 * Same bytes re-uploaded share one key. By default one id per key is kept, so an
 * agent does not receive the same asset N times; `everyCopy` returns all of them
 * for callers that pick among the copies (binding an owner).
 */
export async function resolveFileIdsFromUrls(
  urls: string[],
  ctx: { db: LobeChatDatabase; userId: string; workspaceId?: string },
  options: { everyCopy?: boolean } = {},
): Promise<string[]> {
  if (urls.length === 0) return [];

  // Pass 1: regex on the proxy-URL form; the rest are storage URLs by key.
  const proxyIds = urls.map((url) => url.match(FILE_PROXY_RE)?.[1]);
  const keys = urls.map((url, index) =>
    proxyIds[index] ? undefined : extractStorageKeyFromUrl(url),
  );

  // Pass 2: look up the remaining URLs by storage key in `files`.
  const idsPerKey = new Map<string, string[]>();
  const lookupKeys = [...new Set(keys.filter((key): key is string => !!key))];
  if (lookupKeys.length > 0) {
    const rows = await ctx.db
      .select({ id: files.id, url: files.url })
      .from(files)
      .where(and(buildWorkspaceWhere(ctx, files), inArray(files.url, lookupKeys)));

    for (const row of rows) {
      const ids = idsPerKey.get(row.url);
      if (ids) ids.push(row.id);
      else idsPerKey.set(row.url, [row.id]);
    }
  }

  const seen = new Set<string>();
  urls.forEach((_, index) => {
    const proxyId = proxyIds[index];
    if (proxyId) {
      seen.add(proxyId);
      return;
    }
    const key = keys[index];
    const ids = key ? idsPerKey.get(key) : undefined;
    if (!ids) return;
    if (options.everyCopy) for (const id of ids) seen.add(id);
    else seen.add(ids[0]);
  });
  return [...seen];
}

export async function extractFileIdsFromEditorData(
  json: unknown,
  ctx: { db: LobeChatDatabase; userId: string; workspaceId?: string },
): Promise<string[]> {
  return resolveFileIdsFromUrls(collectAttachmentUrlsFromEditorData(json), ctx);
}
