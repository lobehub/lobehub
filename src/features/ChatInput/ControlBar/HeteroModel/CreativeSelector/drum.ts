/**
 * Motion of the model drum, in item units: position 2.5 sits halfway between
 * the third and fourth names.
 */

/** Stiffness of the settle spring; critical damping decelerates into the stop without overshoot. */
const STIFFNESS = 600;
const DAMPING = 2 * Math.sqrt(STIFFNESS);
/** Integration step, small enough for the spring to stay stable at any frame rate. */
const SUBSTEP = 1 / 240;
/** How far a fling carries: the release velocity times this many seconds. */
const FLING_SECONDS = 0.2;
/** Fraction of a drag past the first or last name that still moves the drum. */
const EDGE_RESISTANCE = 0.3;
/** Fastest fling the drum honours, in names per second. */
const MAX_VELOCITY = 24;

export interface DrumMotion {
  pos: number;
  target: number;
  vel: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Advance the settle spring by `seconds`. Returns true once it rests on the
 * target, snapping the last thousandth so the drum never creeps.
 */
export const stepSpring = (motion: DrumMotion, seconds: number): boolean => {
  for (let left = seconds; left > 0; left -= SUBSTEP) {
    const dt = Math.min(left, SUBSTEP);
    motion.vel += (STIFFNESS * (motion.target - motion.pos) - DAMPING * motion.vel) * dt;
    motion.pos += motion.vel * dt;
  }
  if (Math.abs(motion.target - motion.pos) > 0.001 || Math.abs(motion.vel) > 0.01) return false;
  motion.pos = motion.target;
  motion.vel = 0;
  return true;
};

/** Where a drag at raw position `raw` shows: beyond either end it resists. */
export const rubberBand = (raw: number, last: number): number => {
  if (raw < 0) return raw * EDGE_RESISTANCE;
  if (raw > last) return last + (raw - last) * EDGE_RESISTANCE;
  return raw;
};

export const clampVelocity = (vel: number) => clamp(vel, -MAX_VELOCITY, MAX_VELOCITY);

/**
 * The enabled name nearest `index`, looking first in direction `dir`; stays on
 * `index` when nothing is enabled.
 */
export const nearestEnabled = (
  options: readonly { disabled?: boolean }[],
  index: number,
  dir: 1 | -1 = 1,
): number => {
  for (let distance = 0; distance < options.length; distance += 1) {
    for (const i of [index + distance * dir, index - distance * dir]) {
      if (options[i] && !options[i].disabled) return i;
    }
  }
  return index;
};

/** The name a fling released at `pos` with `vel` names per second comes to rest on. */
export const flingTarget = (
  options: readonly { disabled?: boolean }[],
  pos: number,
  vel: number,
): number => {
  const landing = clamp(Math.round(pos + vel * FLING_SECONDS), 0, options.length - 1);
  return nearestEnabled(options, landing, vel < 0 ? -1 : 1);
};

/**
 * The name a wheel gesture that began on `from` settles on. A scroll that
 * turned the drum a fifth of a name or more moves at least one name, so a short
 * flick is never swallowed by rounding back; a brush of the trackpad below that
 * stays put instead of jumping a whole name.
 */
export const wheelTarget = (
  options: readonly { disabled?: boolean }[],
  from: number,
  target: number,
): number => {
  let index = clamp(Math.round(target), 0, options.length - 1);
  const dir = target < from ? -1 : 1;
  if (index === from && Math.abs(target - from) >= 0.2) {
    index = clamp(from + dir, 0, options.length - 1);
  }
  return nearestEnabled(options, index, dir);
};
