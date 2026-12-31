import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Longest edge of the picture a capture uploads. Vision providers shrink anything
 * larger before the model sees it (Anthropic at 1568 px or about 1.15 MP), so a
 * bigger upload only costs bandwidth and storage, and the provider's own resize
 * would leave the model guessing the scale it must click at.
 */
export const CAPTURE_MAX_EDGE = 1568;
/** Pixel budget of the uploaded picture, Anthropic's no-resize limit. */
export const CAPTURE_MAX_PIXELS = 1_150_000;
/** Lossy WebP quality: UI text stays legible, flat areas cost almost nothing. */
export const CAPTURE_WEBP_QUALITY = 78;

export interface ImageSize {
  height: number;
  width: number;
}

/**
 * Re-encodes the picture at `filePath` as a lossy WebP of exactly this size.
 * The device supplies it, since only the device has an image codec (sharp).
 */
export type CaptureImageEncoder = (filePath: string, size: ImageSize) => Promise<Uint8Array>;

/** What a capture uploads instead of the lossless original AUV keeps in its run store. */
export interface PreparedCaptureImage {
  /** Removes the temporary copy, if one was written. */
  cleanup: () => Promise<void>;
  filePath: string;
  /** Size of the picture at `filePath`, when it could be read. */
  size?: ImageSize;
}

/** The size within {@link CAPTURE_MAX_EDGE} and {@link CAPTURE_MAX_PIXELS}, aspect kept. */
export const fitCaptureSize = ({ height, width }: ImageSize): ImageSize => {
  const scale = Math.min(
    1,
    CAPTURE_MAX_EDGE / Math.max(width, height),
    Math.sqrt(CAPTURE_MAX_PIXELS / (width * height)),
  );
  if (scale >= 1) return { height, width };
  return {
    height: Math.max(1, Math.floor(height * scale)),
    width: Math.max(1, Math.floor(width * scale)),
  };
};

/**
 * Width and height from a PNG or WebP header, without decoding. AUV writes
 * captures as WebP; the size of the stored file can differ from the
 * `pixel_dimensions` AUV reports (a Retina capture is stored at logical size).
 */
export const readImageSize = (buffer: Uint8Array): ImageSize | undefined => {
  const bytes = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89_50_4e_47) {
    return { height: bytes.readUInt32BE(20), width: bytes.readUInt32BE(16) };
  }
  if (bytes.length < 30 || bytes.toString('latin1', 0, 4) !== 'RIFF') return undefined;
  if (bytes.toString('latin1', 8, 12) !== 'WEBP') return undefined;

  const chunk = bytes.toString('latin1', 12, 16);
  if (chunk === 'VP8X') {
    return {
      height: bytes.readUIntLE(27, 3) + 1,
      width: bytes.readUIntLE(24, 3) + 1,
    };
  }
  if (chunk === 'VP8L' && bytes[20] === 0x2f) {
    const bits = bytes.readUInt32LE(21);
    return { height: ((bits >> 14) & 0x3f_ff) + 1, width: (bits & 0x3f_ff) + 1 };
  }
  if (chunk === 'VP8 ' && bytes.readUIntBE(23, 3) === 0x9d_01_2a) {
    return { height: bytes.readUInt16LE(28) & 0x3f_ff, width: bytes.readUInt16LE(26) & 0x3f_ff };
  }
  return undefined;
};

const keepOriginal = (filePath: string, size?: ImageSize): PreparedCaptureImage => ({
  cleanup: async () => {},
  filePath,
  size,
});

/**
 * Shrinks a capture to what a vision model can use before it is uploaded: at
 * most {@link CAPTURE_MAX_EDGE} px on the long edge, lossy WebP. The lossless
 * original stays where AUV wrote it, so it can still be opened at full detail.
 *
 * Without an encoder, or when encoding fails or would not make the file
 * smaller, the original is uploaded as before, still with its size, so the
 * coordinate mapping holds either way.
 */
export const prepareCaptureForUpload = async (
  filePath: string,
  encode?: CaptureImageEncoder,
): Promise<PreparedCaptureImage> => {
  let source: Buffer;
  try {
    source = await readFile(filePath);
  } catch {
    return keepOriginal(filePath);
  }
  const size = readImageSize(source);
  if (!size || !encode) return keepOriginal(filePath, size);

  const target = fitCaptureSize(size);
  let dir: string | undefined;
  try {
    const output = await encode(filePath, target);
    if (output.byteLength >= source.byteLength) return keepOriginal(filePath, size);

    dir = await mkdtemp(path.join(tmpdir(), 'lobehub-capture-'));
    const prepared = path.join(dir, `${path.parse(filePath).name}.webp`);
    await writeFile(prepared, output);
    const cleanupDir = dir;
    return {
      cleanup: () => rm(cleanupDir, { force: true, recursive: true }),
      filePath: prepared,
      size: target,
    };
  } catch {
    if (dir) await rm(dir, { force: true, recursive: true });
    return keepOriginal(filePath, size);
  }
};

/** The part of sharp {@link createSharpCaptureEncoder} uses; sharp itself is the device's to load. */
export type SharpLike = (input: string) => {
  resize: (
    width: number,
    height: number,
    options: { fit: 'fill' },
  ) => { webp: (options: { quality: number }) => { toBuffer: () => Promise<Uint8Array> } };
};

/**
 * A {@link CaptureImageEncoder} over sharp. `loadSharp` runs only when a capture
 * is encoded, so commands without a picture never load the native module; when
 * it gives no sharp, the capture is uploaded as it is.
 */
export const createSharpCaptureEncoder =
  (loadSharp: () => Promise<SharpLike | undefined>): CaptureImageEncoder =>
  async (filePath, { height, width }) => {
    const sharp = await loadSharp();
    if (!sharp) throw new Error('no image encoder on this device');
    return sharp(filePath)
      .resize(width, height, { fit: 'fill' })
      .webp({ quality: CAPTURE_WEBP_QUALITY })
      .toBuffer();
  };
