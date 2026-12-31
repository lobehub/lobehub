import type { SharpLike } from '@lobechat/device-control/computer-use';

let sharpPromise: Promise<SharpLike | undefined> | undefined;

/**
 * sharp, which re-encodes WebP (nativeImage only writes PNG and JPEG). It ships
 * as a native module of the app; a build without it, or one whose binary does
 * not load, gets `undefined`, and its images are uploaded as they are.
 */
export const loadSharp = (): Promise<SharpLike | undefined> =>
  (sharpPromise ??= import('sharp').then(
    (module) => ((module as { default?: unknown }).default ?? module) as SharpLike,
    () => undefined,
  ));
