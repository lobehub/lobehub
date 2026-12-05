import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { resolveMimeType } from '@lobechat/utils/mimeType';
import type { Command } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../../api/client';
import { type EmojiApi, getEmojiApi, type SavedEmoji } from '../../api/emoji';
import { confirm, outputJson, printTable } from '../../utils/format';
import { log } from '../../utils/logger';
import { uploadFileBuffer } from '../../utils/uploadLocalFile';
import { parseImageParams } from '../generate/image';
import { drawSticker, parseStickerSpec, resolveReference, stickerPrompt } from './make';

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

const createEmoji = async (
  image: { buffer: Buffer; fileName: string; fileType: string },
  name?: string,
  packId?: string,
): Promise<SavedEmoji> => {
  if (!FILE_TYPES.has(image.fileType))
    throw new Error('An emoji is a PNG, JPEG, GIF or WebP image');
  if (image.buffer.length > MAX_FILE_BYTES) throw new Error('An emoji image is at most 2 MB');
  const [client, api] = await Promise.all([getTrpcClient(), getEmojiApi()]);
  // Filed as a run's output, which keeps the upload out of the resource library.
  const file = await uploadFileBuffer(client, image, { source: 'tool-result' });
  return (await api['emoji.create'].mutate({ fileId: file.id, name, packId })).data;
};

export const registerEmojiCommand = (program: Command) => {
  const emoji = program
    .command('emoji')
    .alias('sticker')
    .description('Make and manage your custom emojis (stickers) for Channel messages');

  emoji
    .command('list')
    .description('List your emojis, newest first')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { json?: boolean | string }) => {
      const api = await getEmojiApi();
      const { data } = await api['emoji.favorites'].query();
      if (options.json !== undefined)
        return outputJson(
          data.map((item) => ({ ...item, token: token(item) })),
          options.json,
        );
      if (data.length === 0) return console.log('No emojis yet.');
      printTable(
        data.map((item) => [item.name, item.id, item.animated ? 'yes' : '']),
        ['NAME', 'ID', 'ANIMATED'],
      );
    });

  emoji
    .command('add <files...>')
    .description('Add local images to your emojis (PNG, JPEG, GIF or WebP, at most 2 MB each)')
    .option('--name <name>', 'Name for a single image (default: its file name)')
    .option(...PACK_OPTION)
    .option('--json', 'Output JSON')
    .action(async (files: string[], options: { json?: boolean; name?: string; pack?: string }) => {
      if (options.name && files.length > 1) return fail('--name takes a single image');
      const packId = await resolvePack(await getEmojiApi(), options.pack);
      const outcomes: Outcome[] = [];
      for (const file of files)
        outcomes.push(
          await attempt(file, async () => {
            if ((await stat(file)).size > MAX_FILE_BYTES)
              throw new Error('An emoji image is at most 2 MB');
            const buffer = await readFile(file);
            const fileName = path.basename(file);
            const fileType = await resolveMimeType(fileName, buffer);
            return createEmoji({ buffer, fileName, fileType }, options.name, packId);
          }),
        );
      report(outcomes, options.json);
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
              return createEmoji(
                { buffer, fileName: `${prompt}.${extension}`, fileType },
                name,
                packId,
              );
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
