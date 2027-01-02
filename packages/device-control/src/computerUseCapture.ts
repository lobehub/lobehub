import type { AuvCapturedImage, AuvImageToScreen, AuvRunCommandResult } from './computerUse';
import {
  type CaptureImageEncoder,
  type ImageSize,
  prepareCaptureForUpload,
} from './computerUseImage';

/** Commands whose result is the picture itself, under the names of every AUV release. */
const CAPTURE_COMMAND = /^(?:display|screen|window)\.capture(?:Region)?$/;

/** An upload that hangs must not hold back a capture that already succeeded. */
const READ_IMAGE_TIMEOUT_MS = 30_000;

/** What the device's own image read returns: the uploaded file, or text saying why there is none. */
export interface CapturedImageRead {
  content?: string;
  fileType?: string;
  imageFileId?: string;
  imageUrl?: string;
}

interface CapturedArtifact {
  /** Screen rectangle the picture shows, in the logical points input commands take. */
  bounds?: { height: number; width: number; x: number; y: number };
  path: string;
}

const readBounds = (attributes: unknown): CapturedArtifact['bounds'] => {
  const at = (attributes ?? {}) as Record<string, unknown>;
  const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(
    (key) => at[`capture.bounds.${key}`],
  );
  if (![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value)))
    return undefined;
  if ((width as number) <= 0 || (height as number) <= 0) return undefined;
  return { height: height as number, width: width as number, x: x as number, y: y as number };
};

const readCapturedArtifacts = ({
  argv,
  exitCode,
  output,
}: AuvRunCommandResult): CapturedArtifact[] => {
  if (exitCode !== 0 || !CAPTURE_COMMAND.test(argv[1] ?? '')) return [];
  const artifacts = (output as { artifacts?: unknown } | null)?.artifacts;
  if (!Array.isArray(artifacts)) return [];
  return artifacts.flatMap((artifact) =>
    typeof artifact?.file_path === 'string' &&
    typeof artifact.content_type === 'string' &&
    artifact.content_type.startsWith('image/')
      ? [{ bounds: readBounds(artifact.attributes), path: artifact.file_path }]
      : [],
  );
};

const round = (value: number) => Math.round(value * 10_000) / 10_000;

/** How a pixel of the uploaded picture maps to the screen point `input.*` commands take. */
const toScreen = (
  bounds: CapturedArtifact['bounds'],
  size: ImageSize | undefined,
): AuvImageToScreen | undefined =>
  bounds && size
    ? {
        scaleX: round(bounds.width / size.width),
        scaleY: round(bounds.height / size.height),
        x: bounds.x,
        y: bounds.y,
      }
    : undefined;

const withTimeout = async <T>(work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('the image upload timed out')),
      READ_IMAGE_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Uploads the picture a capture command took and puts it on the result's
 * `images`, which is what turns a tool result into image input for the model.
 * AUV itself returns only the path of a file on this device.
 *
 * Other commands (`window.findText`, `display.clickText`, …) also leave a
 * screenshot behind as evidence. Those stay a path: their answer is the text,
 * and a picture on every action would cost more than it tells.
 *
 * `readImage` is the device's own image read, so an upload fails and explains
 * itself as it does for `readFile`. A capture that cannot be uploaded still
 * succeeds and carries the reason as `imageError`.
 *
 * With `encode`, the picture is first shrunk to a lossy WebP a vision model can
 * take without resizing it again (see `prepareCaptureForUpload`); the lossless
 * original stays in AUV's run store. Each uploaded image says its own size and
 * how its pixels map to screen points, so the model clicks at the scale of the
 * picture it actually saw.
 */
export const attachCapturedImages = async (
  result: AuvRunCommandResult,
  readImage: (path: string) => Promise<CapturedImageRead>,
  { encode }: { encode?: CaptureImageEncoder } = {},
): Promise<AuvRunCommandResult> => {
  const artifacts = readCapturedArtifacts(result);
  if (artifacts.length === 0) return result;

  const reads = await Promise.all(
    artifacts.map(async ({ bounds, path }) => {
      try {
        return await withTimeout(
          (async () => {
            const prepared = await prepareCaptureForUpload(path, encode);
            try {
              const read = await readImage(prepared.filePath);
              return { ...read, toScreen: toScreen(bounds, prepared.size), size: prepared.size };
            } finally {
              await prepared.cleanup();
            }
          })(),
        );
      } catch (error) {
        return { content: error instanceof Error ? error.message : String(error) };
      }
    }),
  );
  const images = reads.flatMap(
    (read: CapturedImageRead & { size?: ImageSize; toScreen?: AuvImageToScreen }) =>
      read.imageUrl
        ? [
            {
              fileId: read.imageFileId,
              mediaType: read.fileType,
              url: read.imageUrl,
              ...read.size,
              ...(read.toScreen && { toScreen: read.toScreen }),
            } satisfies AuvCapturedImage,
          ]
        : [],
  );
  if (images.length > 0) return { ...result, images };
  return { ...result, imageError: reads.find(({ content }) => content)?.content ?? 'unknown' };
};
