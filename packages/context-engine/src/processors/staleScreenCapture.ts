import type { Message } from '../types';

export const COMPUTER_USE_IDENTIFIER = 'builtin-computer-use';

const TRIMMED_CAPTURE_PREFIX = '[screen capture trimmed';

const imagesOf = ({ pluginState }: Message): unknown[] | undefined => {
  const images = (pluginState as { images?: unknown } | undefined)?.images;
  return Array.isArray(images) ? images : undefined;
};

/**
 * What an old screen capture is trimmed to, or `undefined` for any other result.
 *
 * A screenshot shows the screen of that moment, and a run takes one after every
 * few actions. The file stays on the device, so an earlier screen can still be
 * opened.
 */
export const trimStaleScreenCapture = (
  identifier: string | undefined,
  message: Message,
): string | undefined => {
  const images = imagesOf(message);
  if (identifier !== COMPUTER_USE_IDENTIFIER || !images?.length) return undefined;

  const { output } = (message.pluginState ?? {}) as { output?: { artifacts?: unknown } };
  const artifacts = Array.isArray(output?.artifacts)
    ? (output.artifacts as { file_path?: unknown }[])
    : [];
  const path = artifacts.find((artifact) => typeof artifact?.file_path === 'string');
  return `${TRIMMED_CAPTURE_PREFIX} — the screen may have changed since. Capture again if you need the current screen.${path ? ` The earlier image is still at ${path.file_path}.` : ''}]`;
};

/**
 * Whether a result is a screen capture, still attached or already trimmed to the
 * placeholder above. Counting the trimmed ones too keeps a capture's position in
 * the run fixed when another processor trims it first.
 */
export const isScreenCapture = (identifier: string | undefined, message: Message): boolean => {
  if (identifier !== COMPUTER_USE_IDENTIFIER || message.pluginError) return false;
  if (imagesOf(message)?.length) return true;
  return typeof message.content === 'string' && message.content.startsWith(TRIMMED_CAPTURE_PREFIX);
};
