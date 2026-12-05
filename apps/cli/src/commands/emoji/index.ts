import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { resolveMimeType } from '@lobechat/utils/mimeType';
import { TRPCClientError } from '@trpc/client';
import type { Command } from 'commander';
import pc from 'picocolors';

import { procedureNotSupportedMessage } from '../../api/channel';
import { getTrpcClient } from '../../api/client';
import { type CustomEmoji, type EmojiApi, getEmojiApi, type SavedEmoji } from '../../api/emoji';
import { confirm, outputJson } from '../../utils/format';
import { log } from '../../utils/logger';
import { uploadFileBuffer } from '../../utils/uploadLocalFile';
import { parseImageParams } from '../generate/image';
import { fstikNameStem, importFstikSet, parseFstikSetName } from './fstik';
import { drawSticker, parseStickerSpec, resolveReference, stickerPrompt } from './make';
import { EMOJI_EXTENSIONS, MANIFEST_FILE, readManifest, resolveStickerFile } from './manifest';

/** The server's limits, checked first so a refused image is not uploaded. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const FILE_TYPES = new Set(['image/gif', 'image/jpeg', 'image/png', 'image/webp']);

const collect = (value: string, previous: string[]) => [...previous, value];

const fail = (message: string): never => {
  log.error(message);
  process.exit(1);
};

/** What a Channel message carries to show the emoji; alone in a message it is a sticker. */
const token = (emoji: { id: string; name: string }) => `<:${emoji.name}:${emoji.id}>`;

/** `收到, 敬礼` → `['收到', '敬礼']`. */
const splitList = (value?: string) =>
  value
    ?.split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);

/** One emoji as an agent reads it: the token to send, then what it shows and answers to. */
const describe = (emoji: CustomEmoji) =>
  [token(emoji), emoji.keywords?.join('/'), emoji.boundEmojis?.join('')].filter(Boolean).join(' ');

interface EmojiMeta {
  boundEmojis?: string[];
  keywords?: string[];
  name?: string;
}

type Outcome = { error: string; source: string } | (SavedEmoji & { source: string });

/** Prints what each source became; any failure makes the command exit 1. */
const report = (outcomes: Outcome[], json?: boolean) => {
  if (json) {
    outputJson(
      outcomes.map((item) =>
        'error' in item
          ? item
          : { ...item.emoji, created: item.created, source: item.source, token: token(item.emoji) },
      ),
    );
  } else {
    for (const item of outcomes) {
      if ('error' in item) log.error(`${item.source}: ${item.error}`);
      else
        console.log(
          `${pc.green('✓')} ${item.created ? 'Added' : 'Already there:'} ${pc.bold(item.emoji.name)}  ${token(item.emoji)}`,
        );
    }
  }
  if (outcomes.some((item) => 'error' in item)) process.exit(1);
};

const attempt = async (source: string, run: () => Promise<SavedEmoji>): Promise<Outcome> => {
  try {
    return { ...(await run()), source };
  } catch (error) {
    return { error: (error as Error).message, source };
  }
};

/** The caller's own pack with this name, made when there is none; without a name, their loose emojis. */
const resolvePack = async (api: EmojiApi, title?: string): Promise<string | undefined> => {
  const name = title?.trim();
  if (!name) return;
  const { data: packs } = await api['emoji.packs'].query();
  const own = packs.find((pack) => pack.owned && pack.title === name);
  return (own ?? (await api['emoji.createPack'].mutate({ title: name })).data).id;
};

const PACK_OPTION = [
  '--pack <name>',
  'Put them in your pack with this name, made when there is none (default: your loose emojis)',
] as const;

type EmojiImage = { buffer: Buffer; fileName: string; fileType: string };

/** How many images upload at once; more made storage reset connections on a slow link. */
const UPLOAD_CONCURRENCY = 4;

/** Uploads an emoji image and returns its file id; a dropped connection is tried once more. */
const uploadEmojiImage = async (image: EmojiImage): Promise<string> => {
  if (!FILE_TYPES.has(image.fileType))
    throw new Error('An emoji is a PNG, JPEG, GIF or WebP image');
  if (image.buffer.length > MAX_FILE_BYTES) throw new Error('An emoji image is at most 2 MB');
  const client = await getTrpcClient();
  // Filed as a run's output, which keeps the upload out of the resource library.
  const upload = () => uploadFileBuffer(client, image, { source: 'tool-result' });
  try {
    return (await upload()).id;
  } catch (error) {
    if (!(error as Error).message.startsWith('Upload to storage failed')) throw error;
    return (await upload()).id;
  }
};

/** The fields `emoji.create` takes for one image; empty lists are left out for older servers. */
const emojiFields = (fileId: string, { boundEmojis, keywords, name }: EmojiMeta) => ({
  fileId,
  name,
  ...(keywords?.length ? { keywords } : {}),
  ...(boundEmojis?.length ? { boundEmojis } : {}),
});

const saveEmoji = async (fileId: string, meta: EmojiMeta, packId?: string): Promise<SavedEmoji> =>
  (await (await getEmojiApi())['emoji.create'].mutate({ ...emojiFields(fileId, meta), packId }))
    .data;

/**
 * A server older than `emoji.createBatch`, or a token that predates its grant (an agent run's,
 * until the server learns it), leaves the per-image `emoji.create`.
 */
const batchUnavailable = (error: unknown) =>
  (error as Error).message === procedureNotSupportedMessage('emoji.createBatch') ||
  (error instanceof TRPCClientError && error.data?.code === 'FORBIDDEN');

/**
 * Whether this server lets the caller make emojis in batches. An empty batch is refused as a bad
 * request where it may, and as missing or forbidden where it may not; nothing is made either way.
 */
const canCreateBatch = async () => {
  try {
    await (await getEmojiApi())['emoji.createBatch'].mutate({ items: [] });
    return true;
  } catch (error) {
    return !batchUnavailable(error);
  }
};

/** Images one `emoji.createBatch` call takes: a whole pack. */
const CREATE_BATCH_LIMIT = 120;

/**
 * Makes emojis from uploaded files in order: in one `emoji.createBatch` call per pack's worth, or
 * one `emoji.create` each on a server without it. Each result stays in its item's place.
 */
const saveEmojis = async (
  items: { fileId: string; meta: EmojiMeta }[],
  packId?: string,
): Promise<(SavedEmoji | Error)[]> => {
  const api = await getEmojiApi();
  const results: (SavedEmoji | Error)[] = [];
  for (let start = 0; start < items.length; start += CREATE_BATCH_LIMIT) {
    const chunk = items.slice(start, start + CREATE_BATCH_LIMIT);
    try {
      const { data } = await api['emoji.createBatch'].mutate({
        items: chunk.map((item) => emojiFields(item.fileId, item.meta)),
        packId,
      });
      results.push(
        ...data.map((result) =>
          'error' in result ? new Error(result.error.message) : (result as SavedEmoji),
        ),
      );
    } catch (error) {
      if (!batchUnavailable(error)) {
        // This chunk's outcome is unknown; report it per image and go on with the next chunk.
        results.push(...chunk.map(() => error as Error));
        continue;
      }
      for (const item of items.slice(start))
        results.push(await saveEmoji(item.fileId, item.meta, packId).catch((e: Error) => e));
      return results;
    }
  }
  return results;
};

/**
 * Adds images as emojis. Uploads, the slow part, run a few at a time; once they are in, the
 * emojis are made in one call, in the order given, so a pack keeps it. A server without batches
 * gets one `emoji.create` per image, each as soon as it can, in the same order.
 */
const addEmojis = async (
  items: { load: () => Promise<EmojiImage>; meta: EmojiMeta; source: string }[],
  packId?: string,
): Promise<Outcome[]> => {
  let active = 0;
  const waiting: (() => void)[] = [];
  const limited = <T>(task: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const start = () => {
        active++;
        task()
          .then(resolve, reject)
          .finally(() => {
            active--;
            waiting.shift()?.();
          });
      };
      if (active < UPLOAD_CONCURRENCY) start();
      else waiting.push(start);
    });
  // Identical images share one upload: the storage key comes from the bytes, and two uploads
  // racing for the same key make the second one fail on the server.
  const byContent = new Map<string, Promise<string>>();
  const uploads = items.map((item) =>
    limited(async () => {
      const image = await item.load();
      const key = `${image.fileType}:${createHash('sha256').update(image.buffer).digest('hex')}`;
      const known = byContent.get(key);
      if (known) return known;
      const upload = uploadEmojiImage(image);
      byContent.set(key, upload);
      return upload;
    }),
  );
  // Each failure is reported in order below; until then it must not count as unhandled.
  for (const upload of uploads) upload.catch(() => undefined);

  // Without batches each emoji is made as soon as its upload and every earlier one is in.
  if (!(await canCreateBatch())) {
    const outcomes: Outcome[] = [];
    for (const [index, item] of items.entries())
      outcomes.push(
        await attempt(item.source, async () => saveEmoji(await uploads[index], item.meta, packId)),
      );
    return outcomes;
  }

  const uploaded = await Promise.allSettled(uploads);
  const ready = uploaded.flatMap((result, index) =>
    result.status === 'fulfilled' ? [{ fileId: result.value, index, meta: items[index].meta }] : [],
  );
  const saved = await saveEmojis(ready, packId);
  const byIndex = new Map(ready.map(({ index }, position) => [index, saved[position]]));
  return uploaded.map((result, index): Outcome => {
    const { source } = items[index];
    if (result.status === 'rejected') return { error: (result.reason as Error).message, source };
    const emoji = byIndex.get(index)!;
    return emoji instanceof Error ? { error: emoji.message, source } : { ...emoji, source };
  });
};

export const registerEmojiCommand = (program: Command) => {
  const emoji = program
    .command('emoji')
    .alias('sticker')
    .description('Make and manage your custom emojis (stickers) for Channel messages');

  emoji
    .command('list')
    .description(
      'List your emojis by pack, one per line as an agent sends it: the token, then what it shows',
    )
    .option('--pack <name>', 'Only this pack ("Favorites" for your loose emojis)')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { json?: boolean | string; pack?: string }) => {
      const api = await getEmojiApi();
      const [{ data: favorites }, { data: packs }] = await Promise.all([
        api['emoji.favorites'].query(),
        api['emoji.packs'].query(),
      ]);
      const groups = [
        { emojis: favorites, title: 'Favorites' },
        ...packs.map((pack) => ({ emojis: pack.emojis, title: pack.title })),
      ].filter((group) => !options.pack || group.title === options.pack.trim());
      if (options.pack && groups.length === 0) return fail(`No pack named "${options.pack}"`);

      if (options.json !== undefined)
        return outputJson(
          groups.flatMap((group) =>
            group.emojis.map((item) => ({ ...item, pack: group.title, token: token(item) })),
          ),
          options.json,
        );
      if (groups.every((group) => group.emojis.length === 0)) return console.log('No emojis yet.');
      for (const group of groups) {
        if (group.emojis.length === 0) continue;
        console.log(pc.bold(`${group.title} (${group.emojis.length})`));
        for (const item of group.emojis) console.log(`  ${describe(item)}`);
      }
    });

  emoji
    .command('add [files...]')
    .description(
      'Add local images to your emojis (PNG, JPEG, GIF or WebP, at most 2 MB each), or a whole set from a manifest',
    )
    .option('--name <name>', 'Name for a single image (default: its file name)')
    .option('--keywords <list>', 'What a single image shows, comma-separated, e.g. "收到,敬礼"')
    .option(
      '--manifest <file>',
      `Add every sticker a ${MANIFEST_FILE} lists (from "lh emoji import"), with its name and keywords; its title is the pack unless --pack gives one`,
    )
    .option(...PACK_OPTION)
    .option('--json', 'Output JSON')
    .action(
      async (
        files: string[],
        options: {
          json?: boolean;
          keywords?: string;
          manifest?: string;
          name?: string;
          pack?: string;
        },
      ) => {
        const single = { keywords: splitList(options.keywords), name: options.name };
        let items: { file: string; meta: EmojiMeta; source: string }[];
        let packName = options.pack;
        if (options.manifest) {
          if (files.length > 0 || single.name || single.keywords)
            return fail('--manifest takes no files, --name or --keywords');
          let manifest;
          try {
            manifest = await readManifest(options.manifest);
          } catch (error) {
            return fail((error as Error).message);
          }
          const dir = path.dirname(options.manifest);
          packName ??= manifest.title;
          items = manifest.stickers.map(({ file, ...meta }) => ({
            file: path.join(dir, file),
            meta,
            source: file,
          }));
        } else {
          if (files.length === 0) return fail('Give image files, or --manifest');
          if ((single.name || single.keywords) && files.length > 1)
            return fail('--name and --keywords take a single image');
          items = files.map((file) => ({ file, meta: single, source: file }));
        }

        const packId = await resolvePack(await getEmojiApi(), packName);
        const outcomes = await addEmojis(
          items.map((item) => ({
            load: async () => {
              const file = options.manifest
                ? await resolveStickerFile(path.dirname(item.file), path.basename(item.file))
                : item.file;
              if ((await stat(file)).size > MAX_FILE_BYTES)
                throw new Error('An emoji image is at most 2 MB');
              const buffer = await readFile(file);
              const fileName = path.basename(file);
              return { buffer, fileName, fileType: await resolveMimeType(fileName, buffer) };
            },
            meta: item.meta,
            source: item.source,
          })),
          packId,
        );
        report(outcomes, options.json);
      },
    );

  const importCommand = emoji
    .command('import')
    .description(
      `Download a sticker set with a ${MANIFEST_FILE} to edit, then add it with "lh emoji add --manifest"`,
    );

  importCommand
    .command('fstik <set>')
    .description(
      'Download a set from fstik.app (its page URL or set name). Video stickers come as WebM: convert them to animated WebP before adding',
    )
    .option('-o, --out <dir>', 'Directory to download into (default: ./<set name>)')
    .option('--force', 'Overwrite an earlier import in that directory, edited names included')
    .option('--json', 'Output JSON')
    .action(async (set: string, options: { force?: boolean; json?: boolean; out?: string }) => {
      let manifest;
      let dir = options.out;
      try {
        dir ??= fstikNameStem(parseFstikSetName(set));
        manifest = await importFstikSet(
          set,
          dir,
          (done, total) => {
            if (!options.json && process.stdout.isTTY)
              process.stdout.write(pc.dim(`\rDownloading ${done}/${total}…`));
          },
          { force: options.force },
        );
      } catch (error) {
        return fail((error as Error).message);
      }
      const manifestPath = path.join(dir, MANIFEST_FILE);
      const toConvert = manifest.stickers.filter(
        ({ file }) => !EMOJI_EXTENSIONS.includes(path.extname(file).toLowerCase()),
      ).length;
      if (options.json) return outputJson({ dir, manifest: manifestPath, toConvert, ...manifest });
      if (process.stdout.isTTY) process.stdout.write('\n');
      console.log(
        `${pc.green('✓')} ${manifest.stickers.length} stickers of ${pc.bold(manifest.title ?? set)} in ${dir}`,
      );
      if (toConvert > 0)
        console.log(
          `${toConvert} of them are video or animated stickers. Convert each to an animated WebP of the same name first, e.g. with ffmpeg and img2webp:\n  ffmpeg -c:v libvpx-vp9 -i 01.webm -vf fps=20 frames/%03d.png && img2webp -loop 0 -lossy -q 75 -d 50 frames/*.png -o 01.webp`,
        );
      console.log(
        `Edit names and keywords in ${manifestPath}, then run: lh emoji add --manifest ${manifestPath}`,
      );
    });

  emoji
    .command('make <descriptions...>')
    .description(
      'Draw stickers with an image model and add them to your emojis; several descriptions make a set. Write "name=description" to name one',
    )
    .option(...PACK_OPTION)
    .option('-s, --style <text>', 'Character and art style shared by the whole set')
    .option(
      '-r, --ref <image>',
      'Reference image that keeps the character the same: a file, URL or emoji ID; repeatable, the model must accept imageUrls',
      collect,
      [],
    )
    .option('-m, --model <model>', 'Image model ID (default: same as "lh gen image")')
    .option('-p, --provider <provider>', 'Provider name')
    .option('--param <key=value>', 'Model parameter, repeatable', collect, [])
    .option('--timeout <sec>', 'How long to wait for each image', '300')
    .option('--json', 'Output JSON')
    .action(
      async (
        descriptions: string[],
        options: {
          json?: boolean;
          model?: string;
          pack?: string;
          param: string[];
          provider?: string;
          ref: string[];
          style?: string;
          timeout: string;
        },
      ) => {
        const specs = descriptions.map(parseStickerSpec);
        if (specs.some((spec) => !spec.prompt)) return fail('A description cannot be empty');
        const timeoutMs = Number(options.timeout) * 1000;
        if (!(timeoutMs > 0)) return fail('--timeout must be a positive number of seconds');
        let params: Record<string, unknown>;
        try {
          params = parseImageParams(options.param);
        } catch (error) {
          return fail((error as Error).message);
        }

        const [client, api] = await Promise.all([getTrpcClient(), getEmojiApi()]);
        // Images cost credits: find out that emojis cannot be saved before drawing any.
        await api['emoji.favorites'].query();
        const packId = await resolvePack(api, options.pack);
        if (options.ref.length > 0)
          params.imageUrls = await Promise.all(
            options.ref.map((reference) => resolveReference(client, api, reference)),
          );

        const generationTopicId = (await client.generationTopic.createTopic.mutate({
          type: 'image',
        })) as string;
        if (!options.json) console.log(pc.dim(`Drawing ${specs.length} sticker(s)…`));
        const drawings = await Promise.allSettled(
          specs.map((spec) =>
            drawSticker(client, stickerPrompt(spec.prompt, options.style), {
              generationTopicId,
              model: options.model,
              params,
              provider: options.provider,
              timeoutMs,
            }),
          ),
        );

        const outcomes: Outcome[] = [];
        for (const [index, drawing] of drawings.entries()) {
          const { name, prompt } = specs[index];
          outcomes.push(
            await attempt(descriptions[index], async () => {
              if (drawing.status === 'rejected') throw drawing.reason;
              const { buffer, extension, fileType } = drawing.value;
              const fileId = await uploadEmojiImage({
                buffer,
                fileName: `${prompt}.${extension}`,
                fileType,
              });
              return saveEmoji(fileId, { name }, packId);
            }),
          );
        }
        report(outcomes, options.json);
      },
    );

  emoji
    .command('save <emojiIds...>')
    .description('Save emojis someone sent (the emj_ ID in <:name:emj_xxx>) to yours')
    .option('--json', 'Output JSON')
    .action(async (ids: string[], options: { json?: boolean }) => {
      const api = await getEmojiApi();
      const outcomes: Outcome[] = [];
      for (const emojiId of ids)
        outcomes.push(
          await attempt(emojiId, async () => (await api['emoji.save'].mutate({ emojiId })).data),
        );
      report(outcomes, options.json);
    });

  emoji
    .command('remove <emojiIds...>')
    .alias('rm')
    .description('Remove emojis from yours; messages that used them keep showing them')
    .option('--yes', 'Skip confirmation prompt')
    .action(async (ids: string[], options: { yes?: boolean }) => {
      if (!options.yes && !(await confirm(`Remove ${ids.length} emoji(s)?`)))
        return console.log('Cancelled.');
      const api = await getEmojiApi();
      for (const emojiId of ids) {
        await api['emoji.remove'].mutate({ emojiId });
        console.log(`${pc.green('✓')} Removed ${emojiId}`);
      }
    });
};
