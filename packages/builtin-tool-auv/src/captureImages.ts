/** Commands whose result is the picture itself, under the names of every AUV release. */
const CAPTURE_COMMAND = /^(?:display|screen|window)\.capture(?:Region)?$/;

const IMAGE_ATTACHED =
  'The captured image is attached to this result. Look at it directly; do not open its file_path with readFile.';

/** An image as a tool result carries it to a vision model (`pluginState.images` entry). */
export interface AuvCapturedImage {
  fileId?: string;
  mediaType?: string;
  url: string;
}

/** What opening one captured file gives: the stored image, or why there is none. */
export interface AuvCaptureRead {
  image?: AuvCapturedImage;
  /** Why the model cannot see the image, in the words of the file read. */
  reason?: string;
}

interface AuvToolOutput {
  content: string;
  state?: unknown;
  success: boolean;
}

const readCapturedPaths = (state: unknown): string[] => {
  const { argv, output } = (state ?? {}) as { argv?: unknown; output?: unknown };
  const command = Array.isArray(argv) ? argv[1] : undefined;
  if (typeof command !== 'string' || !CAPTURE_COMMAND.test(command)) return [];

  const artifacts = (output as { artifacts?: unknown } | null | undefined)?.artifacts;
  if (!Array.isArray(artifacts)) return [];
  return artifacts.flatMap((artifact) =>
    typeof artifact?.file_path === 'string' &&
    typeof artifact.content_type === 'string' &&
    artifact.content_type.startsWith('image/')
      ? [artifact.file_path]
      : [],
  );
};

/**
 * Attaches the picture a capture command took to its own result, so the model
 * sees the screen in the same step. AUV returns only the path of the file, and
 * opening it took a `readFile` call of its own, one more model turn for every
 * look at the screen.
 *
 * Other commands (`window.findText`, `display.clickText`, …) also leave a
 * screenshot behind as evidence. Those stay a path: their answer is the text,
 * and a picture on every action would cost more than it tells.
 *
 * A capture that cannot be opened keeps its result and says why, which leaves
 * the model the `readFile` it always had.
 */
export const withCapturedImages = async <T extends AuvToolOutput>(
  result: T,
  readCapture: (path: string) => Promise<AuvCaptureRead>,
): Promise<T> => {
  if (!result.success) return result;
  const paths = readCapturedPaths(result.state);
  if (paths.length === 0) return result;

  const reads = await Promise.all(
    paths.map((path) =>
      readCapture(path).catch((error): AuvCaptureRead => ({
        reason: error instanceof Error ? error.message : String(error),
      })),
    ),
  );
  const images = reads.flatMap(({ image }) => (image ? [image] : []));
  if (images.length === 0) {
    const reason = reads.find((read) => read.reason)?.reason;
    return {
      ...result,
      content: `${result.content}\n\nThe captured image is not attached${reason ? `: ${reason}` : '.'}`,
    };
  }

  return {
    ...result,
    content: `${result.content}\n\n${IMAGE_ATTACHED}`,
    state: { ...(result.state as object), images },
  };
};
