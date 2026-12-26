import type { BuiltinServerRuntimeOutput } from '@lobechat/types';

import { CRAWL_MAX_URLS } from '../const';

export interface FetchImageResultItem {
  error?: string;
  fileId?: string;
  mediaType?: string;
  /** The original image URL requested by the caller. */
  sourceUrl: string;
  /** The attached image URL (stored file URL or data URL) when fetching succeeded. */
  url?: string;
}

export type ResolveImages = (urls: string[]) => Promise<FetchImageResultItem[]>;

export interface FetchImageState {
  images: Array<{
    fileId?: string;
    mediaType: string;
    url: string;
  }>;
}

const ALLOWED_SINGLE_KEYS = new Set(['url']);
const ALLOWED_MULTI_KEYS = new Set(['urls']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const validateImageUrl = (url: string): string | undefined => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'invalid URL';
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'only http(s) URLs are supported';
  }
  if (parsed.username || parsed.password) {
    return 'URLs with embedded credentials are not supported';
  }
};

export const parseSingleImageArgs = (args: unknown): { error: string } | { url: string } => {
  if (!isRecord(args)) {
    return { error: 'fetchSingleImage requires an object with a non-empty "url" string.' };
  }

  const unknownKeys = Object.keys(args).filter((key) => !ALLOWED_SINGLE_KEYS.has(key));
  if (unknownKeys.length > 0) {
    return {
      error: `Invalid parameter(s) for fetchSingleImage: ${unknownKeys.join(', ')}. Allowed parameters are: url.`,
    };
  }

  if (typeof args.url !== 'string' || args.url.trim().length === 0) {
    return { error: 'fetchSingleImage requires a non-empty "url" string.' };
  }

  return { url: args.url.trim() };
};

export const parseMultiImageArgs = (
  args: unknown,
): { error: string } | { requestedCount: number; urls: string[] } => {
  if (!isRecord(args)) {
    return { error: 'fetchMultiImage requires an object with a non-empty "urls" array.' };
  }

  const unknownKeys = Object.keys(args).filter((key) => !ALLOWED_MULTI_KEYS.has(key));
  if (unknownKeys.length > 0) {
    return {
      error: `Invalid parameter(s) for fetchMultiImage: ${unknownKeys.join(', ')}. Allowed parameters are: urls.`,
    };
  }

  if (
    !Array.isArray(args.urls) ||
    args.urls.length === 0 ||
    args.urls.some((url) => typeof url !== 'string' || url.trim().length === 0)
  ) {
    return {
      error: 'fetchMultiImage requires a non-empty "urls" array of non-empty URL strings.',
    };
  }

  const requestedCount = args.urls.length;
  const uniqueUrls = [...new Set(args.urls.map((url) => (url as string).trim()))];

  return {
    requestedCount,
    urls: uniqueUrls,
  };
};

const failureOutput = (content: string): BuiltinServerRuntimeOutput => ({
  content,
  error: { kind: 'stop', message: content },
  success: false,
});

export const executeFetchImages = async (params: {
  requestedCount?: number;
  resolveImages?: ResolveImages;
  urls: string[];
}): Promise<BuiltinServerRuntimeOutput> => {
  const { requestedCount, resolveImages, urls } = params;
  const uniqueUrls = [...new Set(urls)];
  const uniqueCount = uniqueUrls.length;
  const limitedUrls = uniqueUrls.slice(0, CRAWL_MAX_URLS);
  const header =
    uniqueCount > CRAWL_MAX_URLS
      ? `Requested ${requestedCount ?? uniqueCount} image URLs (${uniqueCount} unique); viewing the first ${CRAWL_MAX_URLS} unique images.`
      : undefined;

  const validated = limitedUrls.map((url) => ({ error: validateImageUrl(url), url }));
  const validUrls = validated.filter((item) => !item.error).map((item) => item.url);

  if (!resolveImages) {
    const content = [
      ...(header ? [header] : []),
      'Viewed 0 image(s):',
      ...validated.map(
        (item, index) =>
          `[${index + 1}] ${item.url} -> failed: ${item.error ?? 'image fetching is not supported in this execution environment'}`,
      ),
      'Image fetching is not supported in this execution environment.',
    ].join('\n');
    return failureOutput(content);
  }

  if (validUrls.length === 0) {
    const content = [
      ...(header ? [header] : []),
      'Viewed 0 image(s):',
      ...validated.map((item, index) => `[${index + 1}] ${item.url} -> failed: ${item.error}`),
    ].join('\n');
    return failureOutput(content);
  }

  let resolved: FetchImageResultItem[];
  try {
    resolved = await resolveImages(validUrls);
  } catch (error) {
    const reason = (error as Error)?.message || 'unknown error';
    resolved = validUrls.map((sourceUrl) => ({ error: reason, sourceUrl }));
  }

  const bySourceUrl = new Map<string, FetchImageResultItem>();
  const withoutSourceUrl: FetchImageResultItem[] = [];
  for (const item of resolved ?? []) {
    if (item.sourceUrl) bySourceUrl.set(item.sourceUrl, item);
    else withoutSourceUrl.push(item);
  }
  let anonymousIndex = 0;

  const entries = validated.map((item) => {
    if (item.error) return { error: item.error, url: item.url };

    const resolvedItem = bySourceUrl.get(item.url) ?? withoutSourceUrl[anonymousIndex++];
    if (!resolvedItem) return { error: 'no image returned', url: item.url };
    if (resolvedItem.error) return { error: resolvedItem.error, url: item.url };
    if (!resolvedItem.url || !resolvedItem.mediaType) {
      return { error: 'image data is unavailable', url: item.url };
    }

    return {
      image: {
        ...(resolvedItem.fileId ? { fileId: resolvedItem.fileId } : {}),
        mediaType: resolvedItem.mediaType,
        url: resolvedItem.url,
      },
      url: item.url,
    };
  });

  const images = entries.flatMap((entry) => (entry.image ? [entry.image] : []));
  let attachedIndex = 0;
  const lines = entries.map((entry, index) => {
    if (!entry.image) {
      return `[${index + 1}] ${entry.url} -> failed: ${entry.error}`;
    }

    attachedIndex += 1;
    const detail = entry.image.fileId
      ? `${entry.image.mediaType}, file ${entry.image.fileId}`
      : entry.image.mediaType;
    return `[${index + 1}] ${entry.url} -> attached as attached image #${attachedIndex} (${detail})`;
  });

  const content = [
    ...(header ? [header] : []),
    `Viewed ${images.length} image(s):`,
    ...lines,
    ...(images.length > 0
      ? ['The attached images are listed in the order of the "attached image #N" markers above.']
      : []),
  ].join('\n');

  if (images.length === 0) return failureOutput(content);

  return {
    content,
    state: { images } satisfies FetchImageState,
    success: true,
  };
};
