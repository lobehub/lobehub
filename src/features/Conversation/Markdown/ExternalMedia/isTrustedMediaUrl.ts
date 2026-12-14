export interface TrustedMediaSources {
  /** The page URL; relative addresses resolve against it and its origin is always trusted. */
  baseUrl: string;
  /** URL prefixes this deployment serves stored files from (`fileUrlPrefixes`). */
  prefixes: readonly string[];
}

/**
 * Whether message content may load this media address without the reader asking.
 *
 * Same-origin addresses, the deployment's own file storage and non-network schemes
 * (`data:`, `blob:`, …) load right away. Any other http(s) address is fetched only after the
 * reader chooses to load it.
 */
export const isTrustedMediaUrl = (src: unknown, { baseUrl, prefixes }: TrustedMediaSources) => {
  if (typeof src !== 'string') return true;

  const value = src.trim();
  if (!value) return true;

  let url: URL;
  let base: URL;
  try {
    base = new URL(baseUrl);
    url = new URL(value, base);
  } catch {
    return false;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  if (url.origin === base.origin) return true;

  return prefixes.some((prefix) => url.href.startsWith(prefix));
};

/** Every URL in an `srcset` value (`"a.png 1x, b.png 2x"`). */
export const parseSrcSet = (srcSet: unknown): string[] => {
  if (typeof srcSet !== 'string') return [];

  return srcSet
    .split(',')
    .map((candidate) => candidate.trim().split(/\s+/)[0])
    .filter(Boolean);
};
