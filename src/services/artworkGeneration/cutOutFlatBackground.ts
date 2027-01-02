/**
 * Image models cannot hand back a real alpha channel here — Nano Banana returns
 * JPEG, and asking it for "a transparent background" makes it *paint* a
 * checkerboard instead. So the full-body prompt asks for one flat, uniform
 * backdrop color and this module keys that backdrop out afterwards, which is
 * what actually produces the transparent PNG the home surface needs.
 */

export interface RgbaImage {
  data: Uint8ClampedArray;
  height: number;
  width: number;
}

export type Rgb = [number, number, number];

export interface CutOutOptions {
  /**
   * The color the prompt asked for, when it was not left to the model. The color
   * itself is then evidence: backdrop the character encloses (between the legs,
   * inside a curl) is cleared too, near colors such as a light blue shirt are
   * kept, and the backdrop tint is taken out of the silhouette. With a color the
   * model picked, this would punch out eye highlights and white collars.
   */
  fixedBackdrop?: Rgb;
  /** Max squared RGB distance from the sampled backdrop that still counts as backdrop. */
  tolerance?: number;
}

export interface CutOutResult {
  /** False when the result was rejected as untrustworthy and `data` was left untouched. */
  applied: boolean;
  /**
   * Bounding box of what survived, or `undefined` when nothing did. Callers crop
   * to it so the stored artwork's edges are the character's edges — see
   * {@link subjectBounds}.
   */
  bounds?: SubjectBounds;
  /** Share of pixels turned fully transparent, 0–1. */
  removedRatio: number;
}

export interface SubjectBounds {
  height: number;
  left: number;
  top: number;
  width: number;
}

/**
 * Box around every pixel the cut-out kept.
 *
 * A model frames a standing character with whatever margin it likes — measured
 * against the built-in artwork, a generated full body filled only 35% of its
 * canvas width where the catalog's fills 75%. Cropping to this box makes the
 * file's edges mean the same thing every time, so one display rule can size any
 * character instead of guessing per source.
 */
export const subjectBounds = ({ data, height, width }: RgbaImage): SubjectBounds | undefined => {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] <= ALPHA_FLOOR) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (maxX < minX || maxY < minY) return;

  return { height: maxY - minY + 1, left: minX, top: minY, width: maxX - minX + 1 };
};

/** Squared distance keeps the hot loop free of `Math.sqrt`. */
const TOLERANCE = 26 * 26 * 3;
/**
 * A fixed backdrop comes back within 45 of its own median, and the closest clothes
 * seen in generated avatars (light blue on violet) start above 600.
 */
const FIXED_BACKDROP_TOLERANCE = 500;
/** How far the model's rendition of a fixed color may be from the color asked for. */
const FIXED_BACKDROP_DRIFT = 900;
/** The widest drawn border still treated as one, as a share of the shorter side. */
const MAX_FRAME_RATIO = 0.05;
const FRAME_MARGIN_RATIO = 0.012;
/** Above this the model lit or textured the backdrop, and the strict match would leave it standing. */
const FLAT_BACKDROP_NOISE = 100;
/** Brightness of the deepest shadow cleared, relative to the backdrop. */
const DARKEST_SHADOW = 0.7;
const SHADOW_TOLERANCE = 300;
/** The smallest patch treated as a cast shadow, as a share of the picture. */
const MIN_SHADOW_RATIO = 0.002;
/** Share of a patch's pixels that lie fully inside it: 0.88 and up for shadows, 0.74 at most for clothes. */
const SMOOTH_PATCH_RATIO = 0.82;
/** Islands smaller than this are what is left of a shadow's edge. */
const CRUMB_RATIO = 0.0005;
/** How far the backdrop color bleeds into the silhouette, in pixels. */
const EDGE_WIDTH = 4;
/** Distance at which a strand too thin to have an inside counts as fully opaque. */
const THIN_STRAND_SPAN = 140;
/** Alpha at or below this is background as far as the subject box is concerned. */
const ALPHA_FLOOR = 16;
/** Below this the backdrop clearly was not flat; above it the character was eaten. */
const MIN_REMOVED_RATIO = 0.05;
const MAX_REMOVED_RATIO = 0.97;

const distanceSquared = (
  data: Uint8ClampedArray,
  offset: number,
  r: number,
  g: number,
  b: number,
): number => {
  const dr = data[offset] - r;
  const dg = data[offset + 1] - g;
  const db = data[offset + 2] - b;

  return dr * dr + dg * dg + db * db;
};

/**
 * True for the backdrop color made darker, which is what a cast shadow is: the
 * doll-like styles are sometimes lit like a studio photo despite the prompt.
 */
const isShadedBackdrop = (
  data: Uint8ClampedArray,
  offset: number,
  r: number,
  g: number,
  b: number,
): boolean => {
  const shade =
    (data[offset] * r + data[offset + 1] * g + data[offset + 2] * b) / (r * r + g * g + b * b);

  return (
    shade >= DARKEST_SHADOW &&
    shade <= 1 &&
    distanceSquared(data, offset, r * shade, g * shade, b * shade) <= SHADOW_TOLERANCE
  );
};

const median = (values: number[]) => {
  values.sort((a, b) => a - b);

  return values[Math.floor(values.length / 2)];
};

/**
 * The backdrop color is read from the frame rather than assumed, so the prompt
 * stays free to pick whatever color contrasts with the character. The median of
 * each channel ignores the few border pixels a pose may legitimately touch.
 */
const sampleBackdrop = ({ data, height, width }: RgbaImage): Rgb => {
  const reds: number[] = [];
  const greens: number[] = [];
  const blues: number[] = [];

  const push = (x: number, y: number) => {
    const offset = (y * width + x) * 4;
    reds.push(data[offset]);
    greens.push(data[offset + 1]);
    blues.push(data[offset + 2]);
  };

  for (let x = 0; x < width; x += 1) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    push(0, y);
    push(width - 1, y);
  }

  return [median(reds), median(greens), median(blues)];
};

interface FixedBackdrop {
  color: Rgb;
  /** Width of a border the model drew around the canvas despite the prompt, usually 0. */
  frame: number;
  /** False when the model lit the backdrop or painted a texture into it. */
  isFlat: boolean;
}

/**
 * Finds the backdrop the prompt asked for by its color. Reading it from the frame
 * is not safe here: the print-like styles sometimes draw a cream border, and
 * keying that out erases the face while the backdrop stays.
 */
const locateFixedBackdrop = (
  { data, height, width }: RgbaImage,
  [r, g, b]: Rgb,
): FixedBackdrop | undefined => {
  const pixelCount = width * height;
  const channels: [number[], number[], number[]] = [[], [], []];

  for (let offset = 0; offset < data.length; offset += 4) {
    if (distanceSquared(data, offset, r, g, b) > FIXED_BACKDROP_DRIFT) continue;
    for (let channel = 0; channel < 3; channel += 1) channels[channel].push(data[offset + channel]);
  }
  if (channels[0].length < pixelCount * MIN_REMOVED_RATIO) return;

  const color = channels.map(median) as Rgb;

  const limit = Math.floor(Math.min(width, height) * MAX_FRAME_RATIO);
  for (let frame = 0; frame <= limit; frame += 1) {
    const distances: number[] = [];
    for (let x = frame; x < width - frame; x += 1) {
      const distance = distanceSquared(data, (frame * width + x) * 4, ...color);
      if (distance <= TOLERANCE * 4) distances.push(distance);
    }
    // The prompt keeps the hair off the top edge, so this row is backdrop or border.
    if (distances.length < (width - frame * 2) / 2) continue;

    distances.sort((a, b) => a - b);

    return {
      color,
      // Drawn borders are uneven, so take a little more than this row shows.
      frame: frame > 0 ? frame + Math.ceil(Math.min(width, height) * FRAME_MARGIN_RATIO) : 0,
      isFlat: distances[Math.floor(distances.length * 0.8)] <= FLAT_BACKDROP_NOISE,
    };
  }

  return { color, frame: 0, isFlat: true };
};

/** Connected area of `matches` pixels that starts at `start`; every pixel in it is marked visited. */
const collectPatch = (
  width: number,
  visited: Uint32Array,
  start: number,
  matches: (pixel: number) => boolean,
): { inner: number; pixels: number[] } => {
  const pixels = [start];
  let inner = 0;
  // Labels the patch, so a neighbor can be told apart from an earlier patch. 0 is unvisited.
  const label = start + 1;
  visited[start] = label;

  // `pixels` grows while it is read: it is both the queue and the result.
  for (let index = 0; index < pixels.length; index += 1) {
    const pixel = pixels[index];
    const x = pixel % width;
    let same = 0;

    for (const neighbor of [
      x > 0 ? pixel - 1 : -1,
      x < width - 1 ? pixel + 1 : -1,
      pixel - width,
      pixel + width,
    ]) {
      if (neighbor < 0 || neighbor >= visited.length) continue;
      if (visited[neighbor] === label) {
        same += 1;
        continue;
      }
      if (visited[neighbor] || !matches(neighbor)) continue;
      visited[neighbor] = label;
      pixels.push(neighbor);
      same += 1;
    }
    if (same === 4) inner += 1;
  }

  return { inner, pixels };
};

/**
 * Clears the shadow a character casts on the backdrop, together with the crumbs
 * it leaves behind. A shadow is one large smooth area; folds and yarn in light
 * blue clothes reach the same color only as a thin or ragged patch.
 * Returns the number of cleared pixels.
 */
const clearCastShadow = ({ data, height, width }: RgbaImage, [r, g, b]: Rgb): number => {
  const pixelCount = width * height;
  const isOpaque = (pixel: number) => data[pixel * 4 + 3] > 0;
  let cleared = 0;

  const clearPatches = (
    matches: (pixel: number) => boolean,
    shouldClear: (patch: { inner: number; pixels: number[] }) => boolean,
  ) => {
    const visited = new Uint32Array(pixelCount);
    for (let start = 0; start < pixelCount; start += 1) {
      if (visited[start] || !matches(start)) continue;
      const patch = collectPatch(width, visited, start, matches);
      if (!shouldClear(patch)) continue;
      for (const pixel of patch.pixels) data[pixel * 4 + 3] = 0;
      cleared += patch.pixels.length;
    }
  };

  clearPatches(
    (pixel) => isOpaque(pixel) && isShadedBackdrop(data, pixel * 4, r, g, b),
    ({ inner, pixels }) =>
      pixels.length >= pixelCount * MIN_SHADOW_RATIO && inner >= pixels.length * SMOOTH_PATCH_RATIO,
  );
  if (cleared > 0) clearPatches(isOpaque, ({ pixels }) => pixels.length < pixelCount * CRUMB_RATIO);

  return cleared;
};

/**
 * Rebuilds the silhouette next to the cleared backdrop. An edge pixel is a blend
 * of the character and the backdrop; the character's share comes from the pixels
 * just inside it, which gives both the alpha and a color without backdrop tint.
 */
const cleanEdge = ({ data, height, width }: RgbaImage, [r, g, b]: Rgb, tolerance: number) => {
  /** 0 = untouched, otherwise 1 + distance in pixels from the cleared backdrop. */
  const depth = new Uint8Array(width * height);
  const forEachNeighbor = (pixel: number, visit: (neighbor: number) => void) => {
    const x = pixel % width;
    const y = (pixel - x) / width;

    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if ((dx || dy) && nx >= 0 && nx < width && ny >= 0 && ny < height) visit(ny * width + nx);
      }
    }
  };

  let ring: number[] = [];
  for (let pixel = 0; pixel < depth.length; pixel += 1) {
    if (data[pixel * 4 + 3] > 0) continue;
    depth[pixel] = 1;
    ring.push(pixel);
  }

  const rings: number[][] = [];
  for (let level = 2; level <= EDGE_WIDTH + 1; level += 1) {
    const next: number[] = [];
    for (const pixel of ring) {
      forEachNeighbor(pixel, (neighbor) => {
        if (depth[neighbor]) return;
        depth[neighbor] = level;
        next.push(neighbor);
      });
    }
    rings.push(next);
    ring = next;
  }

  // Innermost first, so each ring reads colors that are already clean.
  for (const pixels of rings.reverse()) {
    for (const pixel of pixels) {
      const offset = pixel * 4;
      let count = 0;
      let fr = 0;
      let fg = 0;
      let fb = 0;
      forEachNeighbor(pixel, (neighbor) => {
        if (depth[neighbor] && depth[neighbor] <= depth[pixel]) return;
        count += 1;
        fr += data[neighbor * 4];
        fg += data[neighbor * 4 + 1];
        fb += data[neighbor * 4 + 2];
      });

      const cr = data[offset] - r;
      const cg = data[offset + 1] - g;
      const cb = data[offset + 2] - b;
      let alpha: number;

      if (count > 0) {
        const dr = fr / count - r;
        const dg = fg / count - g;
        const db = fb / count - b;
        const span = dr * dr + dg * dg + db * db;
        alpha = span > tolerance ? (cr * dr + cg * dg + cb * db) / span : 1;
      } else {
        // A strand thinner than the edge has no inside to compare with.
        alpha = Math.sqrt(cr * cr + cg * cg + cb * cb) / THIN_STRAND_SPAN;
      }

      if (alpha >= 1) continue;
      alpha = Math.max(alpha, 0);
      data[offset + 3] = Math.round(data[offset + 3] * alpha);
      if (alpha === 0) continue;
      data[offset] = Math.round(r + cr / alpha);
      data[offset + 1] = Math.round(g + cg / alpha);
      data[offset + 2] = Math.round(b + cb / alpha);
    }
  }
};

/**
 * Clears the backdrop of an already-decoded image in place.
 *
 * Only backdrop-colored pixels *connected to the frame* are cleared by default, so
 * the same color inside the character (an eye highlight, a white collar) survives. Pixels
 * that merely sit near the backdrop color get a partial alpha, which keeps the
 * anti-aliased silhouette from turning into a hard jagged edge.
 */
export const cutOutFlatBackground = (image: RgbaImage, options?: CutOutOptions): CutOutResult => {
  const { data, height, width } = image;
  const fixed = options?.fixedBackdrop && locateFixedBackdrop(image, options.fixedBackdrop);
  if (options?.fixedBackdrop && !fixed) return { applied: false, removedRatio: 0 };

  const backdrop = fixed ? fixed.color : sampleBackdrop(image);
  const [r, g, b] = backdrop;
  const strict = !!fixed && fixed.isFlat;
  const tolerance = options?.tolerance ?? (strict ? FIXED_BACKDROP_TOLERANCE : TOLERANCE);

  const pixelCount = width * height;
  const visited = new Uint8Array(pixelCount);
  const stack: number[] = [];

  const push = (pixel: number) => {
    if (visited[pixel]) return;
    visited[pixel] = 1;
    if (distanceSquared(data, pixel * 4, r, g, b) > tolerance * 4) return;
    stack.push(pixel);
  };

  // A drawn border stands between the edge and the backdrop; the seeds below reach past it.
  for (let x = 0; x < width; x += 1) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    push(y * width);
    push(y * width + width - 1);
  }
  if (fixed) {
    // A stricter match than the fill itself: a seed has no connection to vouch for it.
    for (let pixel = 0; pixel < pixelCount; pixel += 1) {
      if (distanceSquared(data, pixel * 4, r, g, b) <= tolerance / 2) push(pixel);
    }
  }

  let removed = 0;

  if (fixed && fixed.frame > 0) {
    for (let pixel = 0; pixel < pixelCount; pixel += 1) {
      const x = pixel % width;
      const y = (pixel - x) / width;
      if (Math.min(x, y, width - 1 - x, height - 1 - y) >= fixed.frame) continue;
      data[pixel * 4 + 3] = 0;
      visited[pixel] = 1;
      removed += 1;
    }
  }

  while (stack.length > 0) {
    const pixel = stack.pop() as number;
    const offset = pixel * 4;
    const distance = distanceSquared(data, offset, r, g, b);

    if (distance <= tolerance) {
      data[offset + 3] = 0;
      removed += 1;
    } else if (fixed) {
      // `cleanEdge` decides about the silhouette once the whole backdrop is known.
      continue;
    } else {
      // Feather zone: the closer to the backdrop, the more transparent.
      const ratio = (distance - tolerance) / (tolerance * 3);
      data[offset + 3] = Math.round(data[offset + 3] * Math.min(1, ratio));
      continue;
    }

    const x = pixel % width;
    const y = (pixel - x) / width;

    if (x > 0) push(pixel - 1);
    if (x < width - 1) push(pixel + 1);
    if (y > 0) push(pixel - width);
    if (y < height - 1) push(pixel + width);
  }

  if (fixed) removed += clearCastShadow(image, backdrop);

  const removedRatio = removed / pixelCount;
  const applied = removedRatio >= MIN_REMOVED_RATIO && removedRatio <= MAX_REMOVED_RATIO;
  if (applied && fixed) cleanEdge(image, backdrop, tolerance);

  return { applied, bounds: applied ? subjectBounds(image) : undefined, removedRatio };
};
