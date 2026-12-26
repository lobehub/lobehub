import { createHash } from 'node:crypto';

// The storage key stays stable across duplicate references to the same object.
export const videoPreviewKey = (storageKey: string) =>
  `video-previews/${createHash('sha256').update(storageKey).digest('hex')}.mp4`;
