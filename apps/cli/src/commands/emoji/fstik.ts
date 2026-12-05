import { access, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  MANIFEST_FILE,
  type ManifestSticker,
  type StickerManifest,
  writeManifest,
} from './manifest';

const API = 'https://api.fstik.app';
const DOWNLOAD_CONCURRENCY = 4;

interface FstikSticker {
  emoji?: string;
  file_id: string;
}

interface FstikSet {
  name: string;
  stickers: FstikSticker[];
  title: string;
  type?: string;
}

/** A set name from an fstik page, a t.me/addstickers link, or the bare name. */
export const parseFstikSetName = (input: string) => {
  const value = input.trim();
  const match = /(?:fstik\.app\/stickerSet|t\.me\/addstickers)\/([\w-]+)/i.exec(value);
  const name = match ? match[1] : value;
  if (!/^[\w-]+$/.test(name)) throw new Error(`Not an fstik sticker set: ${input}`);
  return name;
};

/** `nekopotato_by_favorite_stickers_bot` → `nekopotato`: the stem default names count from. */
export const fstikNameStem = (setName: string) =>
  setName
    .replace(/_by_\w+bot$/i, '')
    .replaceAll(/\W+/g, '_')
    .replaceAll(/^_+|_+$/g, '')
    .slice(0, 28) || 'sticker';

const EXTENSIONS: Record<string, string> = {
  'application/gzip': 'tgs',
  'application/x-tgsticker': 'tgs',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/webm': 'webm',
};

export const fetchFstikSet = async (name: string): Promise<FstikSet> => {
  const response = await fetch(`${API}/getStickerSetByName`, {
    body: JSON.stringify({ name }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  const body = (await response.json().catch(() => ({}))) as {
    message?: string;
    ok?: boolean;
    result?: FstikSet;
  };
  if (!body.ok || !body.result)
    throw new Error(
      `fstik has no sticker set "${name}" (${body.message ?? response.status}); find its fstik name at https://fstik.app`,
    );
  return body.result;
};

const download = async (fileId: string) => {
  const response = await fetch(`${API}/file/${encodeURIComponent(fileId)}/sticker`);
  if (!response.ok) throw new Error(`Download failed: ${response.status}`);
  const type = response.headers.get('content-type')?.split(';')[0].trim() ?? '';
  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    extension: EXTENSIONS[type] ?? 'bin',
  };
};

/**
 * Downloads a whole fstik set into `dir` as `001.webm`, `002.webm`… with a manifest: default
 * names counted from the set name, and each sticker's Telegram emoji as what it answers to.
 */
export const importFstikSet = async (
  input: string,
  dir: string,
  onProgress?: (done: number, total: number) => void,
  options: { force?: boolean } = {},
): Promise<StickerManifest> => {
  // An earlier import holds names and keywords the user wrote; never overwrite it silently.
  const manifestPath = path.join(dir, MANIFEST_FILE);
  const taken = await access(manifestPath).then(
    () => true,
    () => false,
  );
  if (taken && !options.force)
    throw new Error(
      `${manifestPath} already exists from an earlier import; pick another --out, or pass --force to overwrite it`,
    );
  // Any other directory must be new or empty: the numbered files written below would replace
  // whatever the user keeps there under the same names.
  if (!taken) {
    const entries = await readdir(dir).catch(() => []);
    if (entries.length > 0)
      throw new Error(`${dir} is not empty; pick a new or empty directory for --out`);
  }
  const set = await fetchFstikSet(parseFstikSetName(input));
  await mkdir(dir, { recursive: true });
  // Drop the old manifest before touching any file: a run that fails halfway must not leave the
  // old names describing new images. The new manifest is written once every sticker is in.
  if (taken) await rm(manifestPath, { force: true });

  const stem = fstikNameStem(set.name);
  const width = Math.max(2, String(set.stickers.length).length);
  const stickers: ManifestSticker[] = Array.from({ length: set.stickers.length });
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < set.stickers.length) {
      const index = next++;
      const sticker = set.stickers[index];
      const number = String(index + 1).padStart(width, '0');
      const { buffer, extension } = await download(sticker.file_id);
      const file = `${number}.${extension}`;
      // A conversion left by the earlier import being replaced belongs to another sticker;
      // `add --manifest` would take it for this one.
      if (taken)
        await Promise.all(
          ['webp', 'gif', 'png']
            .filter((ext) => ext !== extension)
            .map((ext) => rm(path.join(dir, `${number}.${ext}`), { force: true })),
        );
      await writeFile(path.join(dir, file), buffer);
      stickers[index] = {
        boundEmojis: sticker.emoji ? [sticker.emoji] : [],
        file,
        keywords: [],
        name: `${stem}_${number}`,
      };
      onProgress?.(++done, set.stickers.length);
    }
  };
  await Promise.all(Array.from({ length: DOWNLOAD_CONCURRENCY }, worker));

  const manifest = {
    source: `https://fstik.app/stickerSet/${set.name}`,
    stickers,
    // A pack title holds at most 32 characters.
    title: [...set.title.trim()].slice(0, 32).join(''),
  };
  await writeManifest(dir, manifest);
  return manifest;
};
