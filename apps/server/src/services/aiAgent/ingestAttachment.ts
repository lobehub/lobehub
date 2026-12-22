import { ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import debug from 'debug';
import mime from 'mime';
import sharp from 'sharp';

import { businessFileUploadCheck } from '@/business/server/lambda-routers/file';
import type { Transaction } from '@/database/type';
import type { FileService } from '@/server/services/file';

const log = debug('lobe-server:file-ingestion');

// --------------- Constants ---------------

const MAX_IMAGE_SIZE = 1920;
// Anthropic enforces a 5MB cap on the base64-encoded image payload. Base64
// inflates binary by ~4/3, so a 3MB binary file maps to ~4MB base64 — gives
// comfortable headroom under the 5MB ceiling.
const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // 3MB binary → ~4MB base64
const COMPRESSIBLE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

// --------------- Types ---------------

/**
 * Unified attachment source — the only input step 12 needs.
 * Adapter/platform layer fills buffer + metadata, external URLs just fill url.
 */
export interface AttachmentSource {
  /** Pre-downloaded buffer (from adapter/platform layer) */
  buffer?: Buffer;
  mimeType?: string;
  name?: string;
  size?: number;
  /** External URL (e.g. Discord CDN) — fetched if no buffer */
  url?: string;
}

export interface IngestResult {
  fileId: string;
  isAudio: boolean;
  isImage: boolean;
  isVideo: boolean;
  key: string;
  resolvedUrl: string;
}

// --------------- Image compression ---------------

/**
 * Compress image to match frontend compressImageFile behavior:
 * - Max 1920px on either dimension
 * - Progressively shrink until <= 5MB
 * - Output PNG (preserves alpha, matches canvas.toDataURL default)
 */
async function compressImage(
  buffer: Buffer,
  mimeType: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  try {
    const metadata = await sharp(buffer).metadata();
    const { width = 0, height = 0 } = metadata;

    if (width <= MAX_IMAGE_SIZE && height <= MAX_IMAGE_SIZE && buffer.length <= MAX_IMAGE_BYTES) {
      return { buffer, mimeType };
    }

    let maxSize = MAX_IMAGE_SIZE;
    let result: Buffer;
    do {
      result = await sharp(buffer)
        .resize(maxSize, maxSize, { fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer();
      maxSize = Math.round(maxSize * 0.8);
    } while (result.length > MAX_IMAGE_BYTES && maxSize > 100);

    log(
      'compressed image %dx%d (%d bytes) → %d bytes',
      width,
      height,
      buffer.length,
      result.length,
    );

    return { buffer: result, mimeType: 'image/png' };
  } catch (error) {
    log('image compression failed, using original: %s', error);
    return { buffer, mimeType };
  }
}

// --------------- Public API ---------------

/**
 * Unified file ingestion: normalize → compress → upload → create record.
 *
 * Accepts both buffer (bot adapter) and URL (external platforms) inputs.
 * Applies the same MIME correction, image compression, and metadata as the UI upload path.
 */
export async function ingestAttachment(
  source: AttachmentSource,
  fileService: FileService,
  userId: string,
  workspaceId?: string,
): Promise<IngestResult> {
  log(
    'ingestAttachment: input name=%s, mimeType=%s, hasBuffer=%s, hasUrl=%s, size=%s',
    source.name,
    source.mimeType,
    !!source.buffer,
    !!source.url,
    source.size,
  );

  let buffer: Buffer;
  let mimeType = source.mimeType || 'application/octet-stream';

  // 1. Resolve buffer
  if (source.buffer) {
    buffer = source.buffer;
  } else if (source.url) {
    const response = await ssrfSafeFetch(source.url, undefined, { allowPrivateIPAddress: false });
    if (!response.ok) {
      throw new Error(`Failed to fetch attachment: ${response.status} ${response.statusText}`);
    }
    buffer = Buffer.from(await response.arrayBuffer());

    // Use response header if more specific than what we have
    const headerType = response.headers.get('content-type');
    if (headerType && headerType !== 'application/octet-stream') {
      mimeType = headerType;
    }
  } else {
    throw new Error('AttachmentSource must have either buffer or url');
  }

  // 2. MIME correction from filename.
  // Recover whenever we don't have a usable MIME type — both the generic
  // `application/octet-stream` and bogus non-MIME values some platforms send
  // (e.g. QQ labels c2c file attachments as `"file"`). Without the `includes('/')`
  // guard, a value like `"file"` slips through and an `.m4a` never gets
  // classified as audio, so it's parsed as a document instead of passed to
  // audio-capable models.
  if ((mimeType === 'application/octet-stream' || !mimeType.includes('/')) && source.name) {
    const inferred = mime.getType(source.name);
    if (inferred) {
      log('ingestAttachment: inferred mimeType from filename: %s -> %s', source.name, inferred);
      mimeType = inferred;
    }
  }

  // 3. Compress images
  const isImage = COMPRESSIBLE_TYPES.has(mimeType);
  if (isImage) {
    const compressed = await compressImage(buffer, mimeType);
    buffer = compressed.buffer;
    mimeType = compressed.mimeType;
  }

  // Videos are not compressed, but we still need a resolved URL so the
  // MessageContentProcessor can pass the video to vision/video-capable models.
  const isVideo = !isImage && mimeType.startsWith('video/');

  // Audio is passed through untouched; audio-capable models (e.g. Gemini) receive
  // it as an inline/file media part instead of being parsed into document text.
  const isAudio = !isImage && !isVideo && mimeType.startsWith('audio/');

  log(
    'ingestAttachment: classified name=%s, finalMimeType=%s, isImage=%s, isVideo=%s, isAudio=%s, bufferSize=%d',
    source.name,
    mimeType,
    isImage,
    isVideo,
    isAudio,
    buffer.length,
  );

  // 4. Upload + create record
  const ext = source.name?.split('.').pop() || 'bin';
  const { nanoid } = await import('@lobechat/utils');
  const pathname = `files/${userId}/${nanoid()}/${source.name || `file.${ext}`}`;

  // `uploadFromBuffer` writes straight through `FileService`, which has no quota
  // gate of its own. Charge the post-compression length, since that is what
  // actually lands in storage. Check once up front so an over-quota attachment
  // never reaches storage, then again under the owner lock the file row is
  // written with, since only that one cannot interleave with a concurrent upload.
  const quotaCheck = (transaction?: Transaction) =>
    businessFileUploadCheck({
      actualSize: buffer.length,
      inputSize: source.size ?? buffer.length,
      transaction,
      url: pathname,
      userId,
      workspaceId,
    });

  await quotaCheck();

  const { fileId, key } = await fileService.uploadFromBuffer(
    buffer,
    mimeType,
    pathname,
    quotaCheck,
    {
      owner: { type: 'message' },
    },
  );

  // 5. Resolve access URL for images, videos and audio.
  const resolvedUrl =
    isImage || isVideo || isAudio
      ? await fileService.getFileAccessUrl({ id: fileId, url: key })
      : '';

  log(
    'ingestAttachment: uploaded fileId=%s, key=%s, resolvedUrl=%s',
    fileId,
    key,
    resolvedUrl ? 'set' : '(empty)',
  );

  return { fileId, isAudio, isImage, isVideo, key, resolvedUrl };
}
