import type { Message } from '../types';

const COMPUTER_USE = 'builtin-computer-use';

/**
 * What an old screen capture is trimmed to, or `undefined` for any other result.
 *
 * A screenshot shows the screen of that moment, and a run takes one after every
 * few actions. The file stays on the device, so an earlier screen can still be
 * opened.
 */
export const trimStaleScreenCapture = (
  identifier: string | undefined,
  { pluginState }: Message,
): string | undefined => {
  const { images, output } = (pluginState ?? {}) as {
    images?: unknown[];
    output?: { artifacts?: { file_path?: unknown }[] };
  };
  if (identifier !== COMPUTER_USE || !images?.length) return undefined;

  const path = output?.artifacts?.find((artifact) => typeof artifact?.file_path === 'string');
  return `[screen capture trimmed — the screen may have changed since. Capture again if you need the current screen.${path ? ` The earlier image is still at ${path.file_path}.` : ''}]`;
};
