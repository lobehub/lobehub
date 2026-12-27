import { isSSRFBlockedError, ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import { inferImageMimeTypeFromBytes } from '@lobechat/utils/imageMimeType';
import { readBlobWithLimit } from '@lobechat/utils/imageToBase64';
import { TRPCError } from '@trpc/server';

export const MAX_REMOTE_IMAGE_BYTES = 20 * 1024 * 1024;

const imageExtensions: Record<string, string> = {
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * Errors `ssrfSafeFetch` wraps (as the `cause` of `Fetch failed: …`) when the remote host itself
 * fails: node-fetch's `FetchError` for DNS, connection, TLS and redirect failures, and
 * `AbortError` when our download timeout fires before the host answers or finishes the body.
 */
const REMOTE_HOST_FAILURE_NAMES = new Set(['AbortError', 'FetchError']);

const isRemoteHostFailure = (error: unknown) =>
  error instanceof Error &&
  error.cause instanceof Error &&
  REMOTE_HOST_FAILURE_NAMES.has(error.cause.name);

/**
 * The image URL is the caller's input, so a URL the SSRF policy refuses or a host that cannot be
 * reached is a bad request. Anything else (a misconfigured agent, a bug) stays a server error.
 * The messages stay generic: the raw errors carry the URL.
 */
const toDownloadError = (error: unknown): unknown => {
  if (isSSRFBlockedError(error)) {
    return new TRPCError({ code: 'BAD_REQUEST', message: 'Image URL is not allowed' });
  }
  if (isRemoteHostFailure(error)) {
    return new TRPCError({ code: 'BAD_REQUEST', message: 'Failed to download image' });
  }
  return error;
};

const parseImageUrl = (url: string) => {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
};

export const downloadRemoteImage = async (url: string) => {
  const parsed = parseImageUrl(url);
  if (
    !parsed ||
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password
  ) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid image URL' });
  }

  let blob: Blob;
  try {
    const response = await ssrfSafeFetch(
      url,
      { signal: AbortSignal.timeout(30_000) },
      { maxContentLength: MAX_REMOTE_IMAGE_BYTES + 1 },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Failed to download image' });
    }

    blob = await readBlobWithLimit(response, MAX_REMOTE_IMAGE_BYTES);
  } catch (error) {
    // `readBlobWithLimit` signals an oversized body (declared or streamed) with a RangeError.
    if (error instanceof RangeError) {
      throw new TRPCError({
        code: 'PAYLOAD_TOO_LARGE',
        message: `Image exceeds the ${MAX_REMOTE_IMAGE_BYTES}-byte download limit`,
      });
    }
    throw toDownloadError(error);
  }

  const buffer = Buffer.from(await blob.arrayBuffer());
  const mimeType = await inferImageMimeTypeFromBytes(buffer);
  const extension = mimeType && imageExtensions[mimeType];
  if (!mimeType || !extension) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unsupported image content' });
  }

  return { buffer, extension, mimeType };
};
