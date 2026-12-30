/**
 * Download progress for remote message images.
 *
 * An `<img>` cannot report how far it has loaded, so a large remote image is fetched as a stream
 * instead (its `Content-Length` gives the progress) and shown from an object URL. Anything that
 * cannot be measured that way — a local `blob:`/`data:` copy, a small picture, one the page has
 * already loaded, or a server that sends no CORS headers — keeps plain `<img>` loading.
 */

/** Below this many pixels an image arrives fast enough that a ring would only flash. */
export const MIN_TRACKED_PIXELS = 512 * 512;

/** Object URLs kept for re-mounted images (a virtualized list re-mounts them while scrolling). */
const MAX_CACHED_IMAGES = 64;

const cachedImages = new Map<string, { objectUrl: string; source: string }>();
const sourcesByObjectUrl = new Map<string, string>();
/** Origins whose streamed fetch failed at the network/CORS level; not tried again this session. */
const blockedOrigins = new Set<string>();

export const isLocalImageUrl = (url: string) => url.startsWith('blob:') || url.startsWith('data:');

const originOf = (url: string) => {
  try {
    return new URL(url, globalThis.location?.href).origin;
  } catch {
    return undefined;
  }
};

/** Signed URLs differ per request only in their query, so the cache ignores it. */
export const getImageCacheKey = (url: string) => {
  try {
    const parsed = new URL(url, globalThis.location?.href);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
};

const wasLoadedByPage = (url: string) => {
  try {
    const href = new URL(url, globalThis.location?.href).href;
    return (globalThis.performance?.getEntriesByName?.(href, 'resource').length ?? 0) > 0;
  } catch {
    return false;
  }
};

/** Percentage of `total` bytes received, or undefined when the total is unknown. */
export const getDownloadPercent = (loaded: number, total: number | undefined) => {
  if (!total || total <= 0 || !Number.isFinite(total)) return undefined;
  return Math.min(100, Math.max(0, Math.round((loaded / total) * 100)));
};

export const getCachedImageObjectUrl = (url: string) =>
  cachedImages.get(getImageCacheKey(url))?.objectUrl;

/** The remote URL an object URL made here stands for, so downloads keep the stored file. */
export const resolveImageSource = (src: string) => sourcesByObjectUrl.get(src) ?? src;

/**
 * Whether to fetch the image as a measured stream instead of letting `<img>` load it.
 */
export const shouldTrackImageDownload = ({
  height,
  url,
  width,
}: {
  height?: number;
  url?: string;
  width?: number;
}) => {
  if (!url || isLocalImageUrl(url)) return false;
  if (typeof fetch !== 'function' || typeof ReadableStream === 'undefined') return false;

  const origin = originOf(url);
  if (!origin || blockedOrigins.has(origin)) return false;

  // Unknown size: assume it is worth measuring. Known and small: not.
  if (width && height && width * height < MIN_TRACKED_PIXELS) return false;

  return !wasLoadedByPage(url);
};

const remember = (url: string, objectUrl: string) => {
  const key = getImageCacheKey(url);
  const previous = cachedImages.get(key);
  if (previous) {
    cachedImages.delete(key);
    sourcesByObjectUrl.delete(previous.objectUrl);
    URL.revokeObjectURL(previous.objectUrl);
  }

  cachedImages.set(key, { objectUrl, source: url });
  sourcesByObjectUrl.set(objectUrl, url);

  while (cachedImages.size > MAX_CACHED_IMAGES) {
    const [oldestKey, oldest] = cachedImages.entries().next().value!;
    cachedImages.delete(oldestKey);
    sourcesByObjectUrl.delete(oldest.objectUrl);
    URL.revokeObjectURL(oldest.objectUrl);
  }
};

export class ImageDownloadHttpError extends Error {
  constructor(readonly status: number) {
    super(`Image download failed with HTTP ${status}`);
  }
}

/**
 * Fetch an image as a stream and resolve its object URL, reporting progress when the
 * response carries a `Content-Length`. Rejects on a network/CORS failure (and stops trying
 * that origin) or an HTTP error, after which the caller falls back to `<img src={url}>` so
 * its own error handling still runs.
 */
export const downloadImageWithProgress = async (
  url: string,
  { onProgress, signal }: { onProgress?: (percent: number) => void; signal?: AbortSignal } = {},
): Promise<string> => {
  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (!signal?.aborted) {
      const origin = originOf(url);
      if (origin) blockedOrigins.add(origin);
    }
    throw error;
  }

  if (!response.ok) throw new ImageDownloadHttpError(response.status);

  const type = response.headers.get('content-type') ?? undefined;
  const total = Number(response.headers.get('content-length')) || undefined;
  let blob: Blob;

  if (!response.body || !total) {
    blob = await response.blob();
  } else {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      const percent = getDownloadPercent(loaded, total);
      if (percent !== undefined) onProgress?.(percent);
    }

    blob = new Blob(chunks as BlobPart[], type ? { type } : undefined);
  }

  const objectUrl = URL.createObjectURL(blob);
  remember(url, objectUrl);
  return objectUrl;
};

/** Test-only: forget cached images and blocked origins. */
export const resetImageDownloadCache = () => {
  for (const { objectUrl } of cachedImages.values()) URL.revokeObjectURL(objectUrl);
  cachedImages.clear();
  sourcesByObjectUrl.clear();
  blockedOrigins.clear();
};
