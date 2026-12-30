import { describe, expect, it } from 'vitest';

import {
  cutOutFlatBackground,
  type Rgb as RgbTuple,
  type RgbaImage,
  subjectBounds,
} from './cutOutFlatBackground';

interface Rgb {
  b: number;
  g: number;
  r: number;
}

const ORANGE: Rgb = { b: 40, g: 100, r: 230 };
const SKIN: Rgb = { b: 150, g: 190, r: 240 };
const WHITE: Rgb = { b: 255, g: 255, r: 255 };

/** Paints a flat backdrop with a centered opaque block standing in for the character. */
const makeImage = (
  size: number,
  backdrop: Rgb,
  subject: Rgb,
  subjectInset = Math.floor(size / 4),
): RgbaImage => {
  const data = new Uint8ClampedArray(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const inside =
        x >= subjectInset &&
        x < size - subjectInset &&
        y >= subjectInset &&
        y < size - subjectInset;
      const color = inside ? subject : backdrop;
      const offset = (y * size + x) * 4;
      data[offset] = color.r;
      data[offset + 1] = color.g;
      data[offset + 2] = color.b;
      data[offset + 3] = 255;
    }
  }

  return { data, height: size, width: size };
};

const alphaAt = ({ data, width }: RgbaImage, x: number, y: number) => data[(y * width + x) * 4 + 3];

describe('cutOutFlatBackground', () => {
  it('clears the flat backdrop and keeps the character opaque', () => {
    const image = makeImage(40, ORANGE, SKIN);

    const result = cutOutFlatBackground(image);

    expect(result.applied).toBe(true);
    expect(alphaAt(image, 0, 0)).toBe(0);
    expect(alphaAt(image, 39, 39)).toBe(0);
    expect(alphaAt(image, 20, 20)).toBe(255);
  });

  it('keeps backdrop-colored pixels that are enclosed by the character', () => {
    const image = makeImage(40, WHITE, SKIN);
    // A white highlight inside the subject — same color as the backdrop.
    const offset = (20 * 40 + 20) * 4;
    image.data[offset] = WHITE.r;
    image.data[offset + 1] = WHITE.g;
    image.data[offset + 2] = WHITE.b;

    cutOutFlatBackground(image);

    expect(alphaAt(image, 20, 20)).toBe(255);
    expect(alphaAt(image, 0, 0)).toBe(0);
  });

  it('softens the silhouette instead of leaving a hard key edge', () => {
    const image = makeImage(40, ORANGE, SKIN);
    // An anti-aliased pixel halfway between backdrop and character.
    const offset = (10 * 40 + 20) * 4;
    image.data[offset] = Math.round((ORANGE.r + SKIN.r) / 2);
    image.data[offset + 1] = Math.round((ORANGE.g + SKIN.g) / 2);
    image.data[offset + 2] = Math.round((ORANGE.b + SKIN.b) / 2);

    cutOutFlatBackground(image);

    const alpha = alphaAt(image, 20, 10);
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThan(255);
  });

  it('reports the character box so callers can crop the margin away', () => {
    const image = makeImage(40, ORANGE, SKIN, 10);

    const { bounds } = cutOutFlatBackground(image);

    expect(bounds).toEqual({ height: 20, left: 10, top: 10, width: 20 });
  });

  it('has no character box when the cut-out was rejected', () => {
    const image = makeImage(40, ORANGE, ORANGE);

    const { applied, bounds } = cutOutFlatBackground(image);

    expect(applied).toBe(false);
    expect(bounds).toBeUndefined();
  });

  it('ignores all-transparent input when measuring the character box', () => {
    const size = 8;
    const data = new Uint8ClampedArray(size * size * 4);

    expect(subjectBounds({ data, height: size, width: size })).toBeUndefined();
  });

  it('reports the cut-out as not applied when the backdrop is not flat', () => {
    const size = 40;
    const data = new Uint8ClampedArray(size * size * 4);
    for (let index = 0; index < size * size; index += 1) {
      const offset = index * 4;
      data[offset] = index % 256;
      data[offset + 1] = (index * 3) % 256;
      data[offset + 2] = (index * 7) % 256;
      data[offset + 3] = 255;
    }

    const result = cutOutFlatBackground({ data, height: size, width: size });

    expect(result.applied).toBe(false);
    expect(data[3]).toBe(255);
  });

  it('reports the cut-out as not applied when it would erase the whole frame', () => {
    const image = makeImage(40, ORANGE, ORANGE);

    const result = cutOutFlatBackground(image);

    expect(result.applied).toBe(false);
    expect(result.removedRatio).toBeGreaterThan(0.97);
  });
});

describe('cutOutFlatBackground with a fixed backdrop', () => {
  const VIOLET: Rgb = { b: 242, g: 157, r: 184 };
  const LIGHT_BLUE: Rgb = { b: 243, g: 172, r: 152 };
  const DARK: Rgb = { b: 30, g: 24, r: 28 };
  /** What the prompt asked for; the model answers with something close to it. */
  const fixedBackdrop: RgbTuple = [183, 148, 246];

  const paint = (image: RgbaImage, color: Rgb, inside: (x: number, y: number) => boolean) => {
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        if (!inside(x, y)) continue;
        image.data.set([color.r, color.g, color.b], (y * image.width + x) * 4);
      }
    }
  };
  const block = (from: number, to: number) => (x: number, y: number) =>
    x >= from && x < to && y >= from && y < to;

  it('clears backdrop the character encloses, unlike a color the model picked', () => {
    const kept = makeImage(60, VIOLET, DARK);
    paint(kept, VIOLET, block(26, 34));
    const cleared = { ...kept, data: kept.data.slice() };

    cutOutFlatBackground(kept);
    cutOutFlatBackground(cleared, { fixedBackdrop });

    expect(alphaAt(kept, 30, 30)).toBe(255);
    expect(alphaAt(cleared, 30, 30)).toBe(0);
    expect(alphaAt(cleared, 20, 20)).toBe(255);
  });

  it('keeps clothes whose color is close to the backdrop', () => {
    const image = makeImage(60, VIOLET, LIGHT_BLUE);

    cutOutFlatBackground(image, { fixedBackdrop });

    expect(alphaAt(image, 0, 0)).toBe(0);
    expect(alphaAt(image, 15, 30)).toBe(255);
    expect(alphaAt(image, 30, 30)).toBe(255);
  });

  const SHADOW: Rgb = { b: 194, g: 126, r: 147 };

  it('clears a cast shadow and the crumbs around it', () => {
    const image = makeImage(200, VIOLET, DARK);
    paint(image, SHADOW, (x, y) => x >= 150 && x < 190 && y >= 130 && y < 150);
    paint(image, DARK, (x, y) => x === 170 && y === 140);

    const { bounds } = cutOutFlatBackground(image, { fixedBackdrop });

    expect(alphaAt(image, 160, 135)).toBe(0);
    expect(alphaAt(image, 170, 140)).toBe(0);
    expect(bounds).toEqual({ height: 100, left: 50, top: 50, width: 100 });
  });

  it('keeps ragged folds that have the color of a shadow', () => {
    const image = makeImage(200, VIOLET, LIGHT_BLUE);
    paint(image, SHADOW, (x, y) => x >= 50 && x < 150 && y >= 60 && y < 140 && y % 4 < 2);

    cutOutFlatBackground(image, { fixedBackdrop });

    expect(alphaAt(image, 60, 80)).toBe(255);
    expect(alphaAt(image, 100, 100)).toBe(255);
  });

  it('takes the backdrop tint out of the silhouette', () => {
    const image = makeImage(60, VIOLET, DARK);
    const blend = {
      b: Math.round((VIOLET.b + DARK.b) / 2),
      g: Math.round((VIOLET.g + DARK.g) / 2),
      r: Math.round((VIOLET.r + DARK.r) / 2),
    };
    paint(image, blend, (x, y) => x === 15 && y >= 15 && y < 45);

    cutOutFlatBackground(image, { fixedBackdrop });

    const offset = (30 * 60 + 15) * 4;
    expect(alphaAt(image, 15, 30)).toBeGreaterThan(110);
    expect(alphaAt(image, 15, 30)).toBeLessThan(145);
    expect(Math.abs(image.data[offset] - DARK.r)).toBeLessThan(6);
    expect(Math.abs(image.data[offset + 2] - DARK.b)).toBeLessThan(6);
  });

  it('drops a border drawn around the backdrop and keeps the same color in the face', () => {
    const image = makeImage(200, WHITE, WHITE);
    paint(image, VIOLET, block(3, 197));
    paint(image, DARK, block(60, 140));
    paint(image, WHITE, block(80, 120));

    const { applied, bounds } = cutOutFlatBackground(image, { fixedBackdrop });

    expect(applied).toBe(true);
    expect(alphaAt(image, 0, 0)).toBe(0);
    expect(alphaAt(image, 100, 100)).toBe(255);
    expect(bounds).toEqual({ height: 80, left: 60, top: 60, width: 80 });
  });

  it('is not applied when the requested color is nowhere in the picture', () => {
    const image = makeImage(60, WHITE, DARK);

    const result = cutOutFlatBackground(image, { fixedBackdrop });

    expect(result.applied).toBe(false);
    expect(alphaAt(image, 0, 0)).toBe(255);
  });
});
