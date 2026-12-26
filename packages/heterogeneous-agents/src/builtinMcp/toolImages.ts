import { inferImageMimeTypeFromBytes } from '@lobechat/utils/imageMimeType';
import { readBlobWithLimit } from '@lobechat/utils/readBlobWithLimit';

import type { McpToolResult } from './LobeBuiltinMcpServer';

type McpContentBlock = McpToolResult['content'][number];

/** What the model APIs behind the external agents accept as an image. */
const SUPPORTED_IMAGE_TYPES = new Set(['image/gif', 'image/jpeg', 'image/png', 'image/webp']);

const MAX_IMAGES = 20;
/** 5 MB once base64-encoded, the limit per image of the Anthropic API. */
const MAX_IMAGE_BYTES = 3_750_000;
/** Every image stays in the conversation, and one request may carry 32 MB. */
const MAX_TOTAL_BYTES = 12_000_000;
const DOWNLOAD_TIMEOUT_MS = 20_000;

const downloadImage = async (url: string) => {
  // Plain fetch: the file host of a self-hosted server may be on a private address.
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await readBlobWithLimit(response, MAX_IMAGE_BYTES, 'loadToolImages');
  const bytes = Buffer.from(await blob.arrayBuffer());
  // By content, never by header: an error page must not reach the model as an image.
  const mimeType = await inferImageMimeTypeFromBytes(bytes);
  if (!mimeType || !SUPPORTED_IMAGE_TYPES.has(mimeType)) throw new Error('not a supported image');
  return { bytes, mimeType };
};

export interface ToolImageInput {
  /** Base64-encoded image bytes when already available without an HTTP fetch. */
  data?: string;
  mimeType?: string;
  url?: string;
}

const decodeInlineImage = async (data: string, declaredMimeType?: string) => {
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length === 0) throw new Error('empty image');
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('image exceeds size limit');
  const mimeType = (await inferImageMimeTypeFromBytes(bytes)) ?? declaredMimeType;
  if (!mimeType || !SUPPORTED_IMAGE_TYPES.has(mimeType)) throw new Error('not a supported image');
  return { bytes, mimeType };
};

/**
 * The pictures of a LobeHub tool result as MCP image blocks, in their order. One that cannot be
 * shown becomes a line of text instead, so the agent neither loses the others nor believes it
 * has seen it.
 */
export const loadToolImages = async (images: ToolImageInput[]): Promise<McpContentBlock[]> => {
  const downloads = await Promise.allSettled(
    images.slice(0, MAX_IMAGES).map((image) => {
      if (image.data) return decodeInlineImage(image.data, image.mimeType);
      if (image.url) return downloadImage(image.url);
      return Promise.reject(new Error('missing image source'));
    }),
  );

  let total = 0;
  const blocks = downloads.map((download, index): McpContentBlock => {
    const failed = (reason: string): McpContentBlock => ({
      text: `[Image ${index + 1} could not be shown: ${reason}]`,
      type: 'text',
    });
    if (download.status === 'rejected') {
      return failed((download.reason as Error)?.message ?? 'download failed');
    }
    const { bytes, mimeType } = download.value;
    if (total + bytes.length > MAX_TOTAL_BYTES) {
      return failed('too many large images in one result, ask for fewer');
    }
    total += bytes.length;
    return { data: bytes.toString('base64'), mimeType, type: 'image' };
  });

  if (images.length > MAX_IMAGES) {
    blocks.push({
      text: `[${images.length - MAX_IMAGES} more images are not shown, ask for fewer at a time]`,
      type: 'text',
    });
  }
  return blocks;
};
