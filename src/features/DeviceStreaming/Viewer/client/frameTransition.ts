import { smooth } from './foldPose';

const DURATION_S = 0.9;
// A critically damped spring is within 1% of its target after this many time constants.
const SETTLING = 6.6;
const RATE = SETTLING / DURATION_S;
const STEP_S = 0.002;
/** Drawing the first frame takes longer than this; the rest of it must not skip the beginning. */
const MAX_FRAME_S = 0.05;
const REST = 0.0008;
const REST_SPEED = 0.02;
/** The screen sits in the body from here on; the remaining way turns them back together. */
const SEATED_AT = 0.6;
export const MAX_TURN = 0.6;
/** Side buttons reach this far out of the body. */
const PROTRUSION = 4;

export interface FrameProgress {
  speed: number;
  /** 0 is the flat picture, 1 the device facing front. */
  value: number;
}

interface Size {
  height: number;
  width: number;
}

/** A spring, so that reversing halfway keeps the speed it had. */
export const advanceProgress = (
  { speed, value }: FrameProgress,
  target: 0 | 1,
  elapsedMs: number,
): FrameProgress => {
  for (let left = Math.min(MAX_FRAME_S, elapsedMs / 1000); left > 0; left -= STEP_S) {
    const step = Math.min(STEP_S, left);
    speed += (RATE * RATE * (target - value) - 2 * RATE * speed) * step;
    value += speed * step;
  }
  if (Math.abs(target - value) < REST && Math.abs(speed) < REST_SPEED)
    return { speed: 0, value: target };
  return { speed, value: Math.min(1, Math.max(0, value)) };
};

/** The picture drops into the body while both turn to show its side, then they face front again. */
export const revealPose = (progress: number) => ({
  /** Share of the display's own corner radius. */
  roundness: Math.min(1, progress / SEATED_AT),
  /** 0 is the flat picture's place, 1 the display's place in the body. */
  seat: smooth(progress / SEATED_AT),
  turn: progress === 1 ? 0 : -MAX_TURN * Math.sin(Math.PI * progress),
});

/** How far a body starts behind its place, so that the flat picture covers all of it. */
export const hiddenDepth = (options: {
  body: Size;
  /** From the eye to the front of the body in its place. */
  bodyAway: number;
  picture: Size;
  /** From the eye to the flat picture. */
  pictureAway: number;
}) => {
  const { body, bodyAway, picture, pictureAway } = options;
  const ratio = Math.max(
    (body.width + PROTRUSION * 2) / picture.width,
    (body.height + PROTRUSION * 2) / picture.height,
  );
  return Math.max(0, pictureAway * ratio - bodyAway);
};
