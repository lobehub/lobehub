import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MANIFEST_FILE = 'manifest.json';

/** Extensions an emoji can be made from as they are; anything else has to be converted first. */
export const EMOJI_EXTENSIONS = ['.gif', '.jpeg', '.jpg', '.png', '.webp'];

/** One sticker of a downloaded set: the file it came as, and what it becomes. */
export interface ManifestSticker {
  /** Unicode emojis it answers to; a Telegram sticker carries one. */
  boundEmojis?: string[];
  /** File name next to the manifest, as downloaded. */
  file: string;
  /** What it shows, so pickers find it and agents know when to send it. */
  keywords?: string[];
  /** Shortcode, letters, digits or `_`; the file name when absent. */
  name?: string;
}

/**
 * A sticker set on disk, written by `lh emoji import` and read by `lh emoji add --manifest`. The
 * agent edits `name` and `keywords` between the two, and converts files emojis cannot use.
 */
export interface StickerManifest {
  /** Where the set came from, e.g. its fstik page. */
  source?: string;
  stickers: ManifestSticker[];
  /** The set's title, used as the pack name unless `--pack` gives one. */
  title?: string;
}

export const writeManifest = (dir: string, manifest: StickerManifest) =>
  writeFile(path.join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);

const strings = (value: unknown, field: string): string[] | undefined => {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
    throw new Error(`"${field}" must be a list of strings`);
  return value;
};

export const readManifest = async (file: string): Promise<StickerManifest> => {
  const data = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  if (!Array.isArray(data?.stickers)) throw new Error(`${file} has no "stickers" list`);
  return {
    source: typeof data.source === 'string' ? data.source : undefined,
    stickers: data.stickers.map((item: Record<string, unknown>, index: number) => {
      if (typeof item?.file !== 'string' || !item.file)
        throw new Error(`Sticker ${index + 1} has no "file"`);
      if (item.name !== undefined && typeof item.name !== 'string')
        throw new Error(`Sticker ${index + 1}: "name" must be a string`);
      return {
        boundEmojis: strings(item.boundEmojis, 'boundEmojis'),
        file: item.file,
        keywords: strings(item.keywords, 'keywords'),
        name: item.name || undefined,
      };
    }),
    title: typeof data.title === 'string' ? data.title : undefined,
  };
};

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

/**
 * The file an emoji is made from: the sticker's own when emojis can use it, else a converted one
 * beside it with the same stem (`001.webm` → `001.webp`, `.gif` or `.png`).
 */
export const resolveStickerFile = async (dir: string, file: string) => {
  const source = path.join(dir, file);
  const extension = path.extname(file).toLowerCase();
  if (EMOJI_EXTENSIONS.includes(extension)) return source;
  const stem = source.slice(0, source.length - extension.length);
  for (const candidate of ['.webp', '.gif', '.png'].map((ext) => stem + ext))
    if (await exists(candidate)) return candidate;
  throw new Error(
    `${file} is ${extension.slice(1) || 'not an image'}; convert it to an animated WebP or GIF named ${path.basename(stem)}.webp first`,
  );
};
