import type { AuvCapturedImage, AuvRunCommandResult } from './computerUse';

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

const readCapturedPaths = ({ argv, exitCode, output }: AuvRunCommandResult): string[] => {
  if (exitCode !== 0 || !CAPTURE_COMMAND.test(argv[1] ?? '')) return [];
  const artifacts = (output as { artifacts?: unknown } | null)?.artifacts;
  if (!Array.isArray(artifacts)) return [];
  return artifacts.flatMap((artifact) =>
    typeof artifact?.file_path === 'string' &&
    typeof artifact.content_type === 'string' &&
    artifact.content_type.startsWith('image/')
      ? [artifact.file_path]
      : [],
  );
};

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
 * `readImage` is the device's own image read, so an upload shrinks, fails and
 * explains itself as it does for `readFile`. A capture that cannot be uploaded
 * still succeeds and carries the reason as `imageError`.
 */
export const attachCapturedImages = async (
  result: AuvRunCommandResult,
  readImage: (path: string) => Promise<CapturedImageRead>,
): Promise<AuvRunCommandResult> => {
  const paths = readCapturedPaths(result);
  if (paths.length === 0) return result;

  const reads = await Promise.all(
    paths.map((path) =>
      withTimeout(readImage(path)).catch((error): CapturedImageRead => ({
        content: error instanceof Error ? error.message : String(error),
      })),
    ),
  );
  const images = reads.flatMap(({ fileType, imageFileId, imageUrl }): AuvCapturedImage[] =>
    imageUrl ? [{ fileId: imageFileId, mediaType: fileType, url: imageUrl }] : [],
  );
  if (images.length > 0) return { ...result, images };
  return { ...result, imageError: reads.find(({ content }) => content)?.content ?? 'unknown' };
};
