import { describe, expect, it } from 'vitest';

import { advanceProgress, type FrameProgress, hiddenDepth, revealPose } from './frameTransition';

const FRAME_MS = 1000 / 60;
const run = (from: FrameProgress, target: 0 | 1, frames: number) => {
  const path = [from];
  for (let frame = 0; frame < frames; frame++)
    path.push(advanceProgress(path.at(-1)!, target, FRAME_MS));
  return path;
};

describe('advanceProgress', () => {
  it('arrives without overshooting and then rests', () => {
    const path = run({ speed: 0, value: 0 }, 1, 120).map(({ value }) => value);
    for (const [index, value] of path.entries())
      expect(value).toBeGreaterThanOrEqual(path[index - 1] ?? 0);
    expect(path[54]).toBeGreaterThan(0.98);
    expect(path.at(-1)).toBe(1);
  });

  it('keeps its speed when reversed halfway, then goes all the way back', () => {
    const halfway = run({ speed: 0, value: 0 }, 1, 12).at(-1)!;
    const back = run(halfway, 0, 160);
    expect(halfway.value).toBeGreaterThan(0.3);
    expect(back[1].speed).toBeGreaterThan(0);
    expect(back[1].speed).toBeLessThan(halfway.speed);
    expect(back.at(-1)).toEqual({ speed: 0, value: 0 });
  });

  it('does not skip the beginning after a slow first frame', () => {
    expect(advanceProgress({ speed: 0, value: 0 }, 1, 800).value).toBeLessThan(0.1);
  });
});

describe('revealPose', () => {
  it('is the flat picture at one end and the device facing front at the other', () => {
    expect(revealPose(0)).toMatchObject({ roundness: 0, seat: 0 });
    expect(revealPose(0).turn).toBeCloseTo(0);
    expect(revealPose(1)).toEqual({ roundness: 1, seat: 1, turn: 0 });
  });

  it('shows the side with the picture already in the body', () => {
    expect(revealPose(0.6).seat).toBe(1);
    expect(Math.abs(revealPose(0.6).turn)).toBeGreaterThan(0.5);
  });
});

describe('hiddenDepth', () => {
  const covers = (options: Parameters<typeof hiddenDepth>[0]) => {
    const { body, bodyAway, picture, pictureAway } = options;
    const scale = pictureAway / (bodyAway + hiddenDepth(options));
    return body.width * scale <= picture.width && body.height * scale <= picture.height;
  };

  it('moves back a body that would show around the picture', () => {
    // A half-open foldable is narrower, so it is fitted larger and stands out above and below.
    const options = {
      body: { height: 703, width: 853 },
      bodyAway: 2320,
      picture: { height: 669, width: 951 },
      pictureAway: 4832,
    };
    expect(hiddenDepth(options)).toBeGreaterThan(0);
    expect(covers(options)).toBe(true);
  });

  it('leaves one the picture covers anyway', () => {
    expect(
      hiddenDepth({
        body: { height: 889, width: 431 },
        bodyAway: 2700,
        picture: { height: 667, width: 375 },
        pictureAway: 1905,
      }),
    ).toBe(0);
  });
});
