/** The dial sweeps 270° with a gap at the bottom; 0° points straight up and angles grow clockwise. */
export const DIAL_START_DEG = -135;
export const DIAL_END_DEG = 135;

/** How hot a reasoning level paints: 0 for everyday levels, up to 3 for `ultra`. */
export const EFFORT_TIER: Record<string, number> = { max: 2, persistent: 3, ultra: 3, xhigh: 1 };

/** The most expensive levels, which the dial marks in red. */
export const REDLINE_LEVELS: Record<string, true> = { max: true, persistent: true, ultra: true };

/** Where stop `index` of `count` sits along the sweep, from 0 to 1. */
export const stopFraction = (index: number, count: number) => (count > 1 ? index / (count - 1) : 0);

/**
 * Dial angle of a pointer at `(dx, dy)` from the dial centre, in screen
 * coordinates (y grows downwards): 0° up, 90° right, ±180° straight down.
 */
export const pointerAngle = (dx: number, dy: number) => (Math.atan2(dx, -dy) * 180) / Math.PI;

/** The stop nearest a dial angle; angles in the bottom gap clamp to the nearer end. */
export const stopAtAngle = (deg: number, count: number) => {
  if (count <= 1) return 0;
  const clamped = Math.min(DIAL_END_DEG, Math.max(DIAL_START_DEG, deg));
  return Math.round(((clamped - DIAL_START_DEG) / (DIAL_END_DEG - DIAL_START_DEG)) * (count - 1));
};

/**
 * The speed switch's three positions. "Normal" writes an explicit standard
 * tier, so the label is true even when the CLI config asks for a faster one;
 * Default (inherit the CLI) stays in the simple menu.
 */
export const SPEED_POSITIONS = ['normal', 'fast', 'ultrafast'] as const;
