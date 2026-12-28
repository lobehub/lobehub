import { isSkeletonHandover } from '../skeletonHandover';

let startedAt = 0;

/**
 * How far the light already is, in ms. One loading screen often replaces another (file lookup,
 * then the download, then the renderer): they share one start time, so the light carries on
 * instead of starting over.
 */
export const sketchShift = (now = performance.now()) => {
  if (!isSkeletonHandover(now)) startedAt = now;
  return Math.max(0, now - startedAt);
};
