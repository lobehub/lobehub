import { appEnv } from '@/envs/app';
import { fileEnv } from '@/envs/file';

const parseHttpUrl = (value?: string) => {
  if (!value) return;

  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

    return url;
  } catch {
    return;
  }
};

const withTrailingSlash = (path: string) => (path.endsWith('/') ? path : `${path}/`);

/** `S3_PUBLIC_DOMAIN` may carry a path, so its prefix keeps it. */
const toPrefix = (value?: string) => {
  const url = parseHttpUrl(value);
  if (!url) return;

  return `${url.origin}${withTrailingSlash(url.pathname)}`;
};

/**
 * The bucket's own address on the S3 endpoint, where presigned preview URLs point. Only the
 * bucket, never the whole endpoint: a shared endpoint (AWS, R2, …) also serves other people's
 * buckets.
 */
const toBucketPrefix = (endpoint?: string, bucket?: string, pathStyle?: boolean) => {
  const url = parseHttpUrl(endpoint);
  if (!url || !bucket) return;

  const basePath = withTrailingSlash(url.pathname);

  if (pathStyle) return `${url.origin}${basePath}${bucket}/`;

  return `${url.protocol}//${bucket}.${url.host}${basePath}`;
};

/**
 * URL prefixes this deployment serves stored files from: the app itself (the `/f/:id` file
 * proxy), the public file domain, and the storage bucket. Message content shows media from these
 * right away; media from anywhere else waits for the reader to load it.
 */
export const getFileUrlPrefixes = (): string[] => {
  const appUrl = parseHttpUrl(appEnv.APP_URL);

  const prefixes = [
    appUrl ? `${appUrl.origin}/` : undefined,
    toPrefix(fileEnv.S3_PUBLIC_DOMAIN),
    toBucketPrefix(fileEnv.S3_ENDPOINT, fileEnv.S3_BUCKET, fileEnv.S3_ENABLE_PATH_STYLE),
  ].filter((prefix): prefix is string => !!prefix);

  return [...new Set(prefixes)];
};
