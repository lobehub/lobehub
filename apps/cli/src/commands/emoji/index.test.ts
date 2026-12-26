import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { TRPCClientError } from '@trpc/client';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../utils/logger';
import type * as fit from './fit';
import { loadSharp, SHARP_INSTALL_HINT } from './fit';
import { fstikNameStem, parseFstikSetName } from './fstik';
import { registerEmojiCommand } from './index';
import { parseStickerSpec } from './make';

const { client, upload } = vi.hoisted(() => ({
  client: {
    channel: {
      'emoji.create': { mutate: vi.fn() },
      'emoji.createBatch': { mutate: vi.fn() },
      'emoji.createPack': { mutate: vi.fn() },
      'emoji.favorites': { query: vi.fn() },
      'emoji.packs': { query: vi.fn() },
      'emoji.remove': { mutate: vi.fn() },
      'emoji.renamePack': { mutate: vi.fn() },
      'emoji.resolve': { query: vi.fn() },
      'emoji.save': { mutate: vi.fn() },
      'emoji.update': { mutate: vi.fn() },
    },
    generation: { getGenerationStatus: { query: vi.fn() } },
    generationTopic: { createTopic: { mutate: vi.fn() } },
    image: { createImage: { mutate: vi.fn() } },
  },
  upload: vi.fn(),
}));

vi.mock('./fit', async (importOriginal) => {
  const actual = await importOriginal<typeof fit>();
  return { ...actual, loadSharp: vi.fn(actual.loadSharp) };
});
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
    // Outside an Agent run: no run token and no run named for a login.
    vi.stubEnv('LOBEHUB_JWT', '');
    vi.stubEnv('LOBEHUB_OPERATION_ID', '');
    const actualFit = await vi.importActual<typeof fit>('./fit');
    vi.mocked(loadSharp).mockImplementation(actualFit.loadSharp);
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
    // The server makes a batch as one `create` per item, in order.
    client.channel['emoji.createBatch'].mutate.mockImplementation(async ({ items, packId }) => {
      const data = [];
      for (const item of items)
        data.push(
          (await client.channel['emoji.create'].mutate(packId ? { ...item, packId } : item)).data,
        );
      return { data };
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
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

  it('names the Agent run a login acts for, so the emoji is the Agent’s own', async () => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op_run');
    const file = path.join(dir, 'doge.png');
    await writeFile(file, PNG);
    await run('add', file, '--name', '狗头');

    expect(client.channel['emoji.createBatch'].mutate).toHaveBeenCalledWith({
      items: [{ fileId: 'file_1', name: '狗头' }],
      operationId: 'op_run',
      packId: undefined,
    });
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
    const huge = path.join(dir, 'huge.png');
    await writeFile(text, 'hello');
    await writeFile(huge, Buffer.concat([PNG, Buffer.alloc(21 * 1024 * 1024)]));
    await run('add', text, huge);

    expect(upload).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledTimes(2);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('uploads a large image made small', async () => {
    const sharp = (await import('sharp')).default;
    const file = path.join(dir, 'big.png');
    await writeFile(
      file,
      await sharp({ create: { background: '#0a0', channels: 3, height: 1600, width: 1200 } })
        .png()
        .toBuffer(),
    );
    await run('add', file);

    const [, image] = upload.mock.calls[0];
    expect(image).toMatchObject({ fileName: 'big.jpg', fileType: 'image/jpeg' });
    expect((await sharp(image.buffer).metadata()).height).toBe(480);
  });

  it('adds and draws nothing without sharp, saying how to install it', async () => {
    vi.mocked(loadSharp).mockResolvedValue(undefined);
    const file = path.join(dir, 'doge.png');
    await writeFile(file, PNG);
    await run('add', file);
    await run('make', 'a cat');

    expect(upload).not.toHaveBeenCalled();
    expect(client.generationTopic.createTopic.mutate).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledWith(SHARP_INSTALL_HINT);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('adds a single image with its keywords', async () => {
    const file = path.join(dir, 'salute.png');
    await writeFile(file, PNG);
    await run('add', file, '--name', 'salute', '--keywords', '收到， 敬礼');

    expect(client.channel['emoji.create'].mutate).toHaveBeenCalledWith({
      fileId: 'file_1',
      keywords: ['收到', '敬礼'],
      name: 'salute',
    });
  });

  it('adds a manifest set into the pack its title names, using converted files', async () => {
    const set = path.join(dir, 'set');
    await mkdir(set);
    await writeFile(path.join(set, '01.webm'), 'video');
    await writeFile(path.join(set, '01.webp'), PNG);
    await writeFile(path.join(set, '02.png'), Buffer.concat([PNG, Buffer.from('2')]));
    await writeFile(path.join(set, '03.webm'), 'video');
    await writeFile(
      path.join(set, 'manifest.json'),
      JSON.stringify({
        stickers: [
          { boundEmojis: ['🫡'], file: '01.webm', keywords: ['收到'], name: 'salute' },
          { file: '02.png' },
          { file: '03.webm', name: 'unconverted' },
        ],
        title: '是土豆',
      }),
    );
    client.channel['emoji.packs'].query.mockResolvedValue({ data: [] });
    client.channel['emoji.createPack'].mutate.mockResolvedValue({ data: { id: 'epk_tudou' } });

    await run('add', '--manifest', path.join(set, 'manifest.json'));

    expect(client.channel['emoji.createPack'].mutate).toHaveBeenCalledWith({ title: '是土豆' });
    // Uploads run side by side, so only which files went up is fixed, not in what order.
    expect(upload.mock.calls.map(([, image]) => image.fileName).sort()).toEqual([
      '01.webp',
      '02.png',
    ]);
    expect(client.channel['emoji.create'].mutate.mock.calls.map(([input]) => input)).toEqual([
      {
        boundEmojis: ['🫡'],
        fileId: 'file_1',
        keywords: ['收到'],
        name: 'salute',
        packId: 'epk_tudou',
      },
      { fileId: 'file_1', name: undefined, packId: 'epk_tudou' },
    ]);
    // The video nobody converted is reported, and the others still land.
    expect(errors.mock.calls.flat().join('\n')).toContain('03.webm is webm');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('uploads a few images at once and makes the emojis in order in one call', async () => {
    const files = await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        const file = path.join(dir, `${i + 1}.png`);
        await writeFile(file, Buffer.concat([PNG, Buffer.from(String(i))]));
        return file;
      }),
    );
    let active = 0;
    let peak = 0;
    const finish: (() => void)[] = [];
    upload.mockImplementation(async (_client, image) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => finish.push(resolve));
      active--;
      return { id: `file_${image.fileName}` };
    });

    const done = run('add', ...files);
    await vi.waitFor(() => expect(finish).toHaveLength(8));
    // Later uploads end first; the order still follows the files given.
    for (const index of [7, 6, 5, 4]) finish[index]();
    await vi.waitFor(() => expect(finish).toHaveLength(10));
    for (const index of [9, 8, 3, 2, 1, 0]) finish[index]();
    await done;

    expect(peak).toBe(8);
    expect(client.channel['emoji.createBatch'].mutate).toHaveBeenCalledTimes(1);
    expect(
      client.channel['emoji.createBatch'].mutate.mock.calls[0][0].items.map(
        (item: { fileId: string }) => item.fileId,
      ),
    ).toEqual(files.map((file) => `file_${path.basename(file)}`));
  });

  it('keeps a failed image in its place and makes the rest', async () => {
    const files = await Promise.all(
      ['a', 'b', 'c'].map(async (name) => {
        const file = path.join(dir, `${name}.png`);
        await writeFile(file, Buffer.concat([PNG, Buffer.from(name)]));
        return file;
      }),
    );
    upload.mockImplementation(async (_client, image) => {
      if (image.fileName === 'a.png') throw new Error('Upload failed: 500');
      return { id: `file_${image.fileName}` };
    });
    client.channel['emoji.createBatch'].mutate.mockResolvedValue({
      data: [
        { error: { code: 'BAD_REQUEST', message: 'An emoji name is 1 to 32 letters' } },
        { created: true, emoji: { id: 'emj_cccccccccccc', name: 'c' } },
      ],
    });

    await run('add', ...files, '--json');

    expect(
      client.channel['emoji.createBatch'].mutate.mock.calls[0][0].items.map(
        (item: { fileId: string }) => item.fileId,
      ),
    ).toEqual(['file_b.png', 'file_c.png']);
    expect(JSON.parse(output.mock.calls[0][0])).toEqual([
      { error: 'Upload failed: 500', source: files[0] },
      { error: 'An emoji name is 1 to 32 letters', source: files[1] },
      expect.objectContaining({ name: 'c', source: files[2] }),
    ]);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('reports a failed batch call per image and still makes the next batch', async () => {
    const files = await Promise.all(
      Array.from({ length: 121 }, async (_, i) => {
        const file = path.join(dir, `${i}.png`);
        await writeFile(file, Buffer.concat([PNG, Buffer.from(String(i))]));
        return file;
      }),
    );
    upload.mockImplementation(async (_client, image) => ({ id: `file_${image.fileName}` }));
    client.channel['emoji.createBatch'].mutate
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({
        data: [{ created: true, emoji: { id: 'emj_zzzzzzzzzzzz', name: 'last' } }],
      });

    await run('add', ...files, '--json');

    const outcomes = JSON.parse(output.mock.calls[0][0]);
    expect(outcomes).toHaveLength(121);
    expect(
      outcomes.slice(0, 120).every((item: { error?: string }) => item.error === 'fetch failed'),
    ).toBe(true);
    expect(outcomes[120]).toMatchObject({ name: 'last', source: files[120] });
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('makes them one by one on a server without batches', async () => {
    const files = await Promise.all(
      ['a', 'b'].map(async (name) => {
        const file = path.join(dir, `${name}.png`);
        await writeFile(file, Buffer.concat([PNG, Buffer.from(name)]));
        return file;
      }),
    );
    upload.mockImplementation(async (_client, image) => ({ id: `file_${image.fileName}` }));
    const missing = new TRPCClientError('No procedure found on path "channel.emoji.createBatch"', {
      result: { error: { data: { code: 'NOT_FOUND' } } },
    } as never);
    Object.assign(missing, { data: { code: 'NOT_FOUND' } });
    client.channel['emoji.createBatch'].mutate.mockRejectedValue(missing);
    client.channel.cardGuide = { query: vi.fn(async () => ({})) };

    await run('add', ...files);

    expect(client.channel['emoji.create'].mutate.mock.calls.map(([input]) => input.fileId)).toEqual(
      ['file_a.png', 'file_b.png'],
    );
    expect(exit).not.toHaveBeenCalled();
  });

  it('uploads identical images once when they go up together', async () => {
    const a = path.join(dir, 'a.png');
    const b = path.join(dir, 'b.png');
    await writeFile(a, PNG);
    await writeFile(b, PNG);

    await run('add', a, b);

    expect(upload).toHaveBeenCalledTimes(1);
    expect(client.channel['emoji.create'].mutate.mock.calls.map(([input]) => input.fileId)).toEqual(
      ['file_1', 'file_1'],
    );
    expect(exit).not.toHaveBeenCalled();
  });

  it('lists emojis by pack as an agent sends them', async () => {
    const emoji = (id: string, name: string, extra = {}) => ({
      animated: false,
      height: null,
      id,
      name,
      removed: false,
      url: 'u',
      width: null,
      ...extra,
    });
    client.channel['emoji.favorites'].query.mockResolvedValue({
      data: [emoji('emj_aaaaaaaaaaaa', 'doge')],
    });
    client.channel['emoji.packs'].query.mockResolvedValue({
      data: [
        {
          emojis: [
            emoji('emj_bbbbbbbbbbbb', 'salute', {
              boundEmojis: ['🫡'],
              keywords: ['收到', '敬礼'],
            }),
          ],
          id: 'epk_1',
          owned: true,
          title: '是土豆',
        },
      ],
    });

    await run('list');
    const text = output.mock.calls.flat().join('\n');
    expect(text).toContain('<:doge:emj_aaaaaaaaaaaa>');
    expect(text).toContain('<:salute:emj_bbbbbbbbbbbb> 收到/敬礼 🫡');

    output.mockClear();
    await run('list', '--pack', '是土豆', '--json');
    expect(JSON.parse(output.mock.calls[0][0])).toEqual([
      expect.objectContaining({ pack: '是土豆', token: '<:salute:emj_bbbbbbbbbbbb>' }),
    ]);
  });

  it('downloads an fstik set with a manifest to edit', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith('/getStickerSetByName')
        ? Response.json({
            ok: true,
            result: {
              name: 'nekopotato_by_favorite_stickers_bot',
              stickers: [
                { emoji: '🐱', file_id: 'f1' },
                { emoji: '💋', file_id: 'f2' },
              ],
              title: '是土豆！🥔@tudoupack',
            },
          })
        : new Response('webm-bytes', { headers: { 'content-type': 'video/webm' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const out = path.join(dir, 'tudou');

    await run(
      'import',
      'fstik',
      'https://fstik.app/stickerSet/nekopotato_by_favorite_stickers_bot',
      '--out',
      out,
      '--json',
    );

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      name: 'nekopotato_by_favorite_stickers_bot',
    });
    expect(await readFile(path.join(out, '02.webm'), 'utf8')).toBe('webm-bytes');
    const manifest = JSON.parse(await readFile(path.join(out, 'manifest.json'), 'utf8'));
    expect(manifest).toEqual({
      source: 'https://fstik.app/stickerSet/nekopotato_by_favorite_stickers_bot',
      stickers: [
        { boundEmojis: ['🐱'], file: '01.webm', keywords: [], name: 'nekopotato_01' },
        { boundEmojis: ['💋'], file: '02.webm', keywords: [], name: 'nekopotato_02' },
      ],
      title: '是土豆！🥔@tudoupack',
    });
    expect(JSON.parse(output.mock.calls.at(-1)[0])).toMatchObject({ toConvert: 2 });
  });

  it('refuses to overwrite an earlier import unless forced', async () => {
    const out = path.join(dir, 'neko');
    await mkdir(out);
    await writeFile(
      path.join(out, 'manifest.json'),
      '{"stickers":[{"file":"01.webm","name":"edited"}]}',
    );
    const fetchMock = vi.fn(async () =>
      Response.json({ ok: true, result: { name: 'neko', stickers: [], title: 'Neko' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await run('import', 'fstik', 'neko_by_second_bot', '--out', out);
    expect(errors.mock.calls.flat().join('\n')).toContain('already exists');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await readFile(path.join(out, 'manifest.json'), 'utf8')).toContain('edited');

    await writeFile(path.join(out, '01.webp'), 'old conversion');
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/getStickerSetByName')
        ? Response.json({
            ok: true,
            result: { name: 'neko', stickers: [{ file_id: 'f1' }], title: 'Neko' },
          })
        : new Response('new', { headers: { 'content-type': 'video/webm' } }),
    );
    await run('import', 'fstik', 'neko_by_second_bot', '--out', out, '--force');
    expect(fetchMock).toHaveBeenCalled();
    // The old set's conversion is gone, so the new video has to be converted before adding.
    await expect(readFile(path.join(out, '01.webp'))).rejects.toThrow();
    expect(await readFile(path.join(out, '01.webm'), 'utf8')).toBe('new');
    expect(await readFile(path.join(out, 'manifest.json'), 'utf8')).not.toContain('edited');
  });

  it('refuses a non-empty directory no earlier import made, leaving its files', async () => {
    const out = path.join(dir, 'mine');
    await mkdir(out);
    await writeFile(path.join(out, '01.png'), 'my own picture');
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith('/getStickerSetByName')
        ? Response.json({
            ok: true,
            result: { name: 'neko', stickers: [{ file_id: 'f1' }], title: 'Neko' },
          })
        : new Response('png', { headers: { 'content-type': 'image/png' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await run('import', 'fstik', 'neko', '--out', out);

    expect(errors.mock.calls.flat().join('\n')).toContain('not empty');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await readFile(path.join(out, '01.png'), 'utf8')).toBe('my own picture');
  });

  it('leaves no stale manifest when a forced import fails halfway', async () => {
    const out = path.join(dir, 'neko');
    await mkdir(out);
    await writeFile(path.join(out, 'manifest.json'), '{"stickers":[]}');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/getStickerSetByName')
          ? Response.json({
              ok: true,
              result: {
                name: 'neko',
                stickers: [{ file_id: 'f1' }, { file_id: 'f2' }],
                title: 'N',
              },
            })
          : url.includes('/f2/')
            ? new Response('', { status: 500 })
            : new Response('png', { headers: { 'content-type': 'image/png' } }),
      ),
    );

    await run('import', 'fstik', 'neko', '--out', out, '--force');

    expect(exit).toHaveBeenCalledWith(1);
    await expect(readFile(path.join(out, 'manifest.json'))).rejects.toThrow();
  });

  it('says where to look when fstik has no such set', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ message: 'STICKER_SET_NOT_FOUND', ok: false })),
    );
    await run('import', 'fstik', 'nekopotato', '--out', path.join(dir, 'x'));

    expect(errors.mock.calls.flat().join('\n')).toContain('fstik has no sticker set "nekopotato"');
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

  it('renames an emoji by its id, with new keywords when given', async () => {
    client.channel['emoji.update'].mutate.mockResolvedValue({
      data: { id: 'emj_aaaaaaaaaaaa', keywords: ['收到', '敬礼'], name: '收到' },
    });

    await run('rename', 'emj_aaaaaaaaaaaa', '收到', '--keywords', '收到，敬礼');

    expect(client.channel['emoji.update'].mutate).toHaveBeenCalledWith({
      emojiId: 'emj_aaaaaaaaaaaa',
      keywords: ['收到', '敬礼'],
      name: '收到',
    });
    expect(output.mock.calls.flat().join('\n')).toContain('<:收到:emj_aaaaaaaaaaaa> 收到/敬礼');
  });

  it('renames a pack you made by its title, and refuses one you only added', async () => {
    client.channel['emoji.packs'].query.mockResolvedValue({
      data: [
        { emojis: [], id: 'epk_added', owned: false, title: 'Cats' },
        { emojis: [], id: 'epk_mine', owned: true, title: '表情图' },
      ],
    });
    client.channel['emoji.renamePack'].mutate.mockResolvedValue({
      data: { emojis: [], id: 'epk_mine', owned: true, title: 'LobeHub' },
    });

    await run('rename', '表情图', 'LobeHub');
    expect(client.channel['emoji.renamePack'].mutate).toHaveBeenCalledWith({
      packId: 'epk_mine',
      title: 'LobeHub',
    });
    expect(output.mock.calls.flat().join('\n')).toContain('Renamed pack "表情图" to "LobeHub"');

    await run('rename', 'Cats', 'Dogs');
    expect(errors).toHaveBeenCalledWith('You made no pack named "Cats"');
    expect(exit).toHaveBeenCalledWith(1);
    expect(client.channel['emoji.renamePack'].mutate).toHaveBeenCalledTimes(1);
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

describe('fstik set names', () => {
  it('reads the set name from a page, a Telegram link or the bare name', () => {
    expect(parseFstikSetName('https://fstik.app/stickerSet/neko_by_x_bot?ref=1')).toBe(
      'neko_by_x_bot',
    );
    expect(parseFstikSetName('https://t.me/addstickers/neko')).toBe('neko');
    expect(parseFstikSetName(' neko ')).toBe('neko');
    expect(() => parseFstikSetName('not a set')).toThrow();
  });

  it('counts default names from the set name without the bot suffix', () => {
    expect(fstikNameStem('nekopotato_by_favorite_stickers_bot')).toBe('nekopotato');
    expect(fstikNameStem('sanlangdemao')).toBe('sanlangdemao');
  });
});
