import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import type Sharp from 'sharp';

import { importLocalSharp } from './sharpModule';

/**
 * Every emoji is made small before it is uploaded, by the rules the Lobot apps follow (desktop
 * `stickerFit`, mobile `sticker_fit`): what makes a panel of playing stickers slow is pixels times
 * frames, not bytes, so an animation is brought to 240 px and a still picture to 480 px, and either
 * is refused past 1 MB. A picture that already fits is uploaded as it is.
 */
export const EMOJI_MAX_BYTES = 1024 * 1024;
export const EMOJI_ANIMATED_SIDE = 240;
export const EMOJI_STILL_SIDE = 480;

/** Sources larger than this are not even read: no sticker needs one. */
export const EMOJI_MAX_SOURCE_BYTES = 20 * 1024 * 1024;

/**
 * The WebAssembly build goes with sharp: the desktop app runs `lh` on its own hardened runtime,
 * which macOS lets load only native code the app signed, so sharp's prebuilt binary is refused
 * there. sharp falls back to `@img/sharp-wasm32` by itself when its native binary fails to load.
 */
const SHARP_PACKAGES = 'sharp @img/sharp-wasm32';
const SHARP_INSTALL = `\`npm install -g ${SHARP_PACKAGES}\` (or \`bun add -g ${SHARP_PACKAGES}\`)`;

export const SHARP_INSTALL_HINT = `Emojis are made small before upload with sharp, an optional dependency of lh that is not installed here. Install it once with ${SHARP_INSTALL}, then run the command again`;

/** sharp is there, but its native binary does not load in this runtime. */
export const sharpUnloadableHint = (location: string) =>
  `sharp is installed (${location}) but its native binary does not load here: the desktop app's lh may only load code the app signed. Install it with its WebAssembly build, which loads anywhere: ${SHARP_INSTALL}, then run the command again`;

type SharpModule = typeof Sharp;

export class SharpMissingError extends Error {
  constructor(message = SHARP_INSTALL_HINT) {
    super(message);
    this.name = 'SharpMissingError';
  }
}

export class EmojiTooLargeError extends Error {
  constructor() {
    super('The emoji is too large even made small: at most 1 MB at 240 px (animated) or 480 px');
    this.name = 'EmojiTooLargeError';
  }
}

const globalRoots = () => {
  const roots: string[] = [];
  try {
    roots.push(
      execFileSync('npm', ['root', '-g'], {
        encoding: 'utf8',
        // On Windows npm is `npm.cmd`, which only a shell can launch.
        shell: process.platform === 'win32',
        stdio: 'pipe',
        timeout: 5000,
      }).trim(),
    );
  } catch {
    // no npm on PATH
  }
  // npm's default global folder on Windows, for when npm itself cannot be run.
  if (process.platform === 'win32' && process.env.APPDATA)
    roots.push(path.join(process.env.APPDATA, 'npm', 'node_modules'));
  roots.push(path.join(os.homedir(), '.bun', 'install', 'global', 'node_modules'));
  return roots.filter(Boolean);
};

let sharpPromise: Promise<SharpModule | undefined> | undefined;
/** Where a sharp was found that would not load, to say so instead of asking for an install. */
let unloadableSharp: string | undefined;

const isNotFound = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'MODULE_NOT_FOUND' || code === 'ERR_MODULE_NOT_FOUND';
};

/**
 * sharp loads a native binary per platform, so it is not bundled. It is found next to the CLI
 * (a global install of both puts them side by side), else in the global npm or bun packages,
 * which is where it must be for the CLI the desktop app runs from its own folder.
 */
export const loadSharp = (): Promise<SharpModule | undefined> =>
  (sharpPromise ??= (async () => {
    try {
      const module = (await importLocalSharp()) as unknown as { default?: SharpModule };
      return module.default ?? (module as unknown as SharpModule);
    } catch (error) {
      if (!isNotFound(error)) unloadableSharp = 'next to lh';
    }
    for (const root of globalRoots()) {
      const requireFromRoot = createRequire(path.join(root, 'noop.js'));
      let entry: string;
      try {
        entry = requireFromRoot.resolve('sharp');
      } catch {
        continue; // not installed there
      }
      try {
        return requireFromRoot(entry) as SharpModule;
      } catch {
        unloadableSharp = root;
      }
    }
  })());

/** What to tell the user when `loadSharp` found no sharp it could use. */
export const sharpUnavailableHint = () =>
  unloadableSharp ? sharpUnloadableHint(unloadableSharp) : SHARP_INSTALL_HINT;

export const requireSharp = async (): Promise<SharpModule> => {
  const sharp = await loadSharp();
  if (!sharp) throw new SharpMissingError(sharpUnavailableHint());
  return sharp;
};

export interface EmojiImage {
  buffer: Buffer;
  fileName: string;
  fileType: string;
}

export interface FittedEmoji extends EmojiImage {
  animated: boolean;
  height: number;
  width: number;
}

const scaledSize = (width: number, height: number, side: number) => {
  const longest = Math.max(width, height);
  if (longest <= side) return { height, width };
  const scale = side / longest;
  return {
    height: Math.max(1, Math.round(height * scale)),
    width: Math.max(1, Math.round(width * scale)),
  };
};

const renamed = (fileName: string, extension: string) =>
  `${path.basename(fileName, path.extname(fileName))}.${extension}`;

/** A frame whose duration is unknown plays at 100 ms, as browsers do. */
const DEFAULT_DELAY_MS = 100;

const fitAnimation = async (
  sharp: SharpModule,
  image: EmojiImage,
  meta: Sharp.Metadata,
): Promise<FittedEmoji> => {
  const pages = meta.pages ?? 1;
  const width = meta.width ?? 0;
  const height = meta.pageHeight ?? Math.round((meta.height ?? 0) / pages);
  if (
    image.fileType === 'image/gif' &&
    image.buffer.length <= EMOJI_MAX_BYTES &&
    Math.max(width, height) <= EMOJI_ANIMATED_SIDE
  )
    return { ...image, animated: true, height, width };

  const delays = Array.from({ length: pages }, (_, index) => {
    const delay = meta.delay?.[index] ?? 0;
    return delay > 0 ? Math.max(20, delay) : DEFAULT_DELAY_MS;
  });
  const smaller = Math.round(EMOJI_ANIMATED_SIDE * 0.83);
  const tries: [number, number][] = [
    [EMOJI_ANIMATED_SIDE, 1],
    [smaller, 1],
    [smaller, 2],
    [Math.round(EMOJI_ANIMATED_SIDE * 0.67), 2],
  ];
  // An animated resize works frame by frame: the size given is one frame's.
  for (const [side, step] of tries) {
    const size = scaledSize(width, height, side);
    let buffer: Buffer;
    if (step === 1) {
      buffer = await sharp(image.buffer, { animated: true })
        .resize(size.width, size.height, { fit: 'fill' })
        .gif({ delay: delays, loop: 0 })
        .toBuffer();
    } else {
      // Every other frame, each shown as long as the frames it stands for.
      const { data, info } = await sharp(image.buffer, { animated: true })
        .resize(size.width, size.height, { fit: 'fill' })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const frameBytes = size.width * size.height * 4;
      const kept: Buffer[] = [];
      const keptDelays: number[] = [];
      for (let start = 0; start < pages; start += step) {
        kept.push(data.subarray(start * frameBytes, (start + 1) * frameBytes));
        keptDelays.push(delays.slice(start, start + step).reduce((sum, delay) => sum + delay, 0));
      }
      buffer = await sharp(Buffer.concat(kept), {
        raw: {
          channels: 4,
          height: size.height * kept.length,
          pageHeight: size.height,
          premultiplied: info.premultiplied,
          width: size.width,
        },
      })
        .gif({ delay: keptDelays, loop: 0 })
        .toBuffer();
    }
    if (buffer.length <= EMOJI_MAX_BYTES)
      return {
        animated: true,
        buffer,
        fileName: renamed(image.fileName, 'gif'),
        fileType: 'image/gif',
        ...size,
      };
  }
  throw new EmojiTooLargeError();
};

const fitStill = async (
  sharp: SharpModule,
  image: EmojiImage,
  meta: Sharp.Metadata,
): Promise<FittedEmoji> => {
  // EXIF orientation 5–8 turns the picture a quarter: `.rotate()` below swaps width and height,
  // so the size to fit is the upright one.
  const quarterTurn = (meta.orientation ?? 1) >= 5;
  const width = (quarterTurn ? meta.height : meta.width) ?? 0;
  const height = (quarterTurn ? meta.width : meta.height) ?? 0;
  if (image.buffer.length <= EMOJI_MAX_BYTES && Math.max(width, height) <= EMOJI_STILL_SIDE)
    return { ...image, animated: false, height, width };

  // Only an image whose alpha is not all opaque needs a PNG.
  const transparent = meta.hasAlpha ? !(await sharp(image.buffer).stats()).isOpaque : false;
  for (const side of [
    EMOJI_STILL_SIDE,
    Math.round(EMOJI_STILL_SIDE * 0.75),
    Math.round(EMOJI_STILL_SIDE / 2),
  ]) {
    const size = scaledSize(width, height, side);
    const resized = sharp(image.buffer).rotate().resize(size.width, size.height, { fit: 'fill' });
    const buffer = transparent
      ? await resized.png({ compressionLevel: 9 }).toBuffer()
      : await resized.flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer();
    if (buffer.length <= EMOJI_MAX_BYTES)
      return {
        animated: false,
        buffer,
        fileName: renamed(image.fileName, transparent ? 'png' : 'jpg'),
        fileType: transparent ? 'image/png' : 'image/jpeg',
        ...size,
      };
  }
  throw new EmojiTooLargeError();
};

/**
 * The image as it should be uploaded: unchanged when it already fits, otherwise made smaller. An
 * animation stays animated, as a GIF; a still one becomes a PNG when it has transparency and a
 * JPEG when not.
 */
export const fitEmoji = async (image: EmojiImage): Promise<FittedEmoji> => {
  const sharp = await requireSharp();
  const meta = await sharp(image.buffer, { animated: true }).metadata();
  return (meta.pages ?? 1) > 1 ? fitAnimation(sharp, image, meta) : fitStill(sharp, image, meta);
};
