import type { SubjectBounds } from './cutOutFlatBackground';

/** Space above the hair, as a share of the bust's height. */
const HEADROOM = 0.06;

/**
 * Square crop that rests a head-and-shoulders portrait on its bottom edge.
 *
 * Print-like styles end the chest in a vignette above the edge no matter what the
 * prompt says. On paper that reads as a print; once the backdrop is gone it is a
 * bust floating in the avatar slot.
 */
export const seatBust = (
  { height, left, top, width }: SubjectBounds,
  canvas: { height: number; width: number },
): SubjectBounds => {
  const bottom = top + height;
  const side = Math.min(
    Math.round(Math.max(height * (1 + HEADROOM), width)),
    canvas.width,
    canvas.height,
  );
  const centered = Math.round(left + width / 2 - side / 2);

  return {
    height: side,
    left: Math.min(Math.max(centered, 0), canvas.width - side),
    // May start above the canvas: that part of the crop is simply transparent.
    top: bottom - side,
    width: side,
  };
};
