import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../utils/logger';
import { registerEmojiCommand } from './index';
import { parseStickerSpec } from './make';

const { client, upload } = vi.hoisted(() => ({
  client: {
    channel: {
      'emoji.create': { mutate: vi.fn() },
      'emoji.createPack': { mutate: vi.fn() },
      'emoji.favorites': { query: vi.fn() },
      'emoji.packs': { query: vi.fn() },
      'emoji.remove': { mutate: vi.fn() },
      'emoji.resolve': { query: vi.fn() },
      'emoji.save': { mutate: vi.fn() },
    },
    generation: { getGenerationStatus: { query: vi.fn() } },
    generationTopic: { createTopic: { mutate: vi.fn() } },
    image: { createImage: { mutate: vi.fn() } },
  },
  upload: vi.fn(),
}));

vi.mock('../../api/client', () => ({ getTrpcClient: vi.fn(async () => client) }));
vi.mock('../../utils/uploadLocalFile', () => ({
  uploadFileBuffer: upload,
  uploadLocalFile: vi.fn(),
}));

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const run = async (...args: string[]) => {
  const program = new Command().exitOverride();
  registerEmojiCommand(program);
  await program.parseAsync(['emoji', ...args], { from: 'user' });
};

describe('lh emoji', () => {
  let dir: string;
  let output: ReturnType<typeof vi.spyOn>;
  let errors: ReturnType<typeof vi.spyOn>;
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.resetAllMocks();
    const { getTrpcClient } = await import('../../api/client');
    vi.mocked(getTrpcClient).mockResolvedValue(client as never);
    dir = await mkdtemp(path.join(os.tmpdir(), 'lh-emoji-'));
    output = vi.spyOn(console, 'log').mockImplementation(() => {});
    errors = vi.spyOn(log, 'error').mockImplementation(() => {});
    exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    upload.mockResolvedValue({ id: 'file_1' });
    client.channel['emoji.favorites'].query.mockResolvedValue({ data: [] });
    client.channel['emoji.create'].mutate.mockImplementation(async ({ name }) => ({
      data: { created: true, emoji: { id: 'emj_aaaaaaaaaaaa', name: name ?? 'auto' } },
    }));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await rm(dir, { force: true, recursive: true });
  });

  it('adds a local image and prints the token a message carries', async () => {
    const file = path.join(dir, 'doge.png');
    await writeFile(file, PNG);
    await run('add', file, '--name', '狗头');

    expect(client.channel['emoji.create'].mutate).toHaveBeenCalledWith({
      fileId: 'file_1',
      name: '狗头',
    });
    expect(output.mock.calls.flat().join('\n')).toContain('<:狗头:emj_aaaaaaaaaaaa>');
    expect(exit).not.toHaveBeenCalled();
  });

  it('fills the caller’s pack of that name, making it only when there is none', async () => {
    const file = path.join(dir, 'doge.png');
    await writeFile(file, PNG);
    // Someone else's pack of the same name is not theirs to fill.
    client.channel['emoji.packs'].query.mockResolvedValue({
      data: [
        { id: 'epk_other', owned: false, title: 'Cats' },
        { id: 'epk_dogs', owned: true, title: 'Dogs' },
      ],
    });
    client.channel['emoji.createPack'].mutate.mockResolvedValue({ data: { id: 'epk_cats' } });

    await run('add', file, '--pack', 'Dogs');
    expect(client.channel['emoji.createPack'].mutate).not.toHaveBeenCalled();
    await run('add', file, '--pack', 'Cats');
    expect(client.channel['emoji.createPack'].mutate).toHaveBeenCalledWith({ title: 'Cats' });
    expect(client.channel['emoji.create'].mutate.mock.calls.map(([input]) => input.packId)).toEqual(
      ['epk_dogs', 'epk_cats'],
    );
  });

  it('refuses a file the server would refuse, without uploading it', async () => {
    const text = path.join(dir, 'notes.txt');
    const large = path.join(dir, 'large.png');
    await writeFile(text, 'hello');
    await writeFile(large, Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]));
    await run('add', text, large);

    expect(upload).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledTimes(2);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('draws a set, and one failed drawing does not lose the others', async () => {
    client.generationTopic.createTopic.mutate.mockResolvedValue('gt_1');
    client.image.createImage.mutate.mockImplementation(async ({ params }) => ({
      data: {
        generations: [
          { asyncTaskId: params.prompt.includes('saluting') ? 'ok' : 'bad', id: 'gen_1' },
        ],
      },
    }));
    client.generation.getGenerationStatus.query.mockImplementation(async ({ asyncTaskId }) =>
      asyncTaskId === 'ok'
        ? {
            generation: { asset: { thumbnailUrl: 'https://s3/a.png?sig', url: 'https://s3/raw' } },
            status: 'success',
          }
        : { error: { message: 'moderated' }, status: 'error' },
    );
    const download = vi.fn(async () => new Response(PNG));
    vi.stubGlobal('fetch', download);

    await run('make', '收到=saluting', 'sleeping', '--style', 'orange cat', '--json');

    expect(download).toHaveBeenCalledExactlyOnceWith('https://s3/a.png?sig');
    expect(client.image.createImage.mutate.mock.calls[0][0].params.prompt).toContain('orange cat');
    expect(JSON.parse(output.mock.calls[0][0])).toEqual([
      expect.objectContaining({ name: '收到', token: '<:收到:emj_aaaaaaaaaaaa>' }),
      { error: 'moderated', source: 'sleeping' },
    ]);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('draws nothing when the server cannot save emojis', async () => {
    client.channel['emoji.favorites'].query.mockRejectedValue(new Error('refused'));

    await expect(run('make', 'a cat')).rejects.toThrow('refused');
    expect(client.image.createImage.mutate).not.toHaveBeenCalled();
  });
});

describe('parseStickerSpec', () => {
  it('reads a name only when it is a valid one', () => {
    expect(parseStickerSpec('加班=asleep')).toEqual({ name: '加班', prompt: 'asleep' });
    expect(parseStickerSpec('a sign saying 1+1=2')).toEqual({ prompt: 'a sign saying 1+1=2' });
  });
});
