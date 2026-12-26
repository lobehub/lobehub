import { randomBytes } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { FileTransferUpdate } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { safeFileName } from '../downloads';
import { FILE_CHUNK_BYTES, FILE_WINDOW_BYTES, type FileWire } from '../protocol';
import { FileReceiver } from '../receiver';
import { FileSender } from '../sender';

describe('sending files to the streamed Mac', () => {
  let root: string;
  let downloads: string;
  let allowed: boolean;
  let updates: FileTransferUpdate[];
  let toMac: FileWire[];
  let revealed: string[];
  let receiver: FileReceiver;
  let sender: FileSender;
  let deliver: boolean;
  let maxBytes: number | undefined;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'lobe-files-'));
    downloads = path.join(root, 'Downloads');
    allowed = true;
    deliver = true;
    maxBytes = undefined;
    updates = [];
    toMac = [];
    revealed = [];
    receiver = new FileReceiver({
      allowed: () => allowed,
      directory: downloads,
      maxBytes: () => maxBytes,
      reveal: (file) => revealed.push(file),
      send: (wire) => sender.onMessage(wire),
    });
    sender = new FileSender({
      available: () => true,
      now: () => Infinity,
      onUpdate: (update) => updates.push(update),
      send: (wire) => {
        toMac.push(wire);
        if (deliver) void receiver.onMessage(wire);
      },
    });
  });
  afterEach(async () => {
    sender.close();
    receiver.close();
    await rm(root, { force: true, recursive: true });
  });

  const local = async (name: string, content: Buffer | string) => {
    const file = path.join(root, name);
    await writeFile(file, content);
    return file;
  };
  const settled = (id: number) =>
    vi.waitFor(() => {
      const update = updates.find((item) => item.id === id && item.state !== 'sending');
      expect(update).toBeDefined();
      return update!;
    });
  const messages = (t: string) =>
    toMac.filter((wire) => typeof wire === 'string' && JSON.parse(wire).t === t);

  it("refuses a file bigger than the relay's limit and says what the limit is", async () => {
    maxBytes = 10;
    sender.add(1, await local('small.txt', 'tiny'));
    sender.add(2, await local('big.txt', 'x'.repeat(11)));
    expect(await settled(1)).toMatchObject({ state: 'done' });
    expect(await settled(2)).toEqual({
      id: 2,
      message: '10',
      reason: 'too_large_for_relay',
      state: 'failed',
    });
    expect(await readdir(downloads)).toEqual(['small.txt']);
  });

  it('saves every file byte for byte, an empty one too, and leaves nothing else behind', async () => {
    const big = randomBytes(FILE_WINDOW_BYTES * 3 + 7);
    sender.add(1, await local('big.bin', big));
    sender.add(2, await local('empty.txt', ''));
    expect(await settled(1)).toEqual({ id: 1, savedAs: 'big.bin', state: 'done' });
    expect(await settled(2)).toEqual({ id: 2, savedAs: 'empty.txt', state: 'done' });
    expect((await readFile(path.join(downloads, 'big.bin'))).equals(big)).toBe(true);
    expect((await readdir(downloads)).sort()).toEqual(['big.bin', 'empty.txt']);
  });

  it('numbers a file whose name is taken instead of replacing it', async () => {
    await mkdir(downloads);
    await writeFile(path.join(downloads, 'a.txt'), 'theirs');
    sender.add(1, await local('a.txt', 'mine'));
    expect(await settled(1)).toMatchObject({ savedAs: 'a 2.txt' });
    expect(await readFile(path.join(downloads, 'a.txt'), 'utf8')).toBe('theirs');
    expect(await readFile(path.join(downloads, 'a 2.txt'), 'utf8')).toBe('mine');
  });

  it('keeps a hostile name inside the downloads folder', async () => {
    await receiver.onMessage(JSON.stringify({ id: 1, name: '../../evil.sh', size: 2, t: 'offer' }));
    await receiver.onMessage(Buffer.from('hi'));
    expect(await readdir(downloads)).toEqual(['.._.._evil.sh']);
    expect(safeFileName('..')).toBe('file');
    expect(Buffer.byteLength(safeFileName(`${'文'.repeat(200)}.pdf`))).toBeLessThanOrEqual(240);
    expect(safeFileName(`${'文'.repeat(200)}.pdf`)).toMatch(/\.pdf$/);
  });

  it('refuses a file while the viewer may not see the desktop', async () => {
    allowed = false;
    sender.add(1, await local('a.txt', 'x'));
    expect(await settled(1)).toMatchObject({ reason: 'not_allowed', state: 'failed' });
    await expect(readdir(downloads)).rejects.toThrow();
  });

  it('never has more than the window on its way, so input is not stuck behind a file', async () => {
    deliver = false;
    sender.add(1, await local('big.bin', randomBytes(FILE_WINDOW_BYTES * 4)));
    await vi.waitFor(() => expect(messages('offer')).toHaveLength(1));
    sender.onMessage(JSON.stringify({ id: 1, t: 'accept' }));
    const chunks = () => toMac.filter((wire) => typeof wire !== 'string').length;
    await vi.waitFor(() => expect(chunks()).toBe(FILE_WINDOW_BYTES / FILE_CHUNK_BYTES));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(chunks()).toBe(FILE_WINDOW_BYTES / FILE_CHUNK_BYTES);
    sender.onMessage(JSON.stringify({ id: 1, received: FILE_CHUNK_BYTES, t: 'ack' }));
    await vi.waitFor(() => expect(chunks()).toBe(FILE_WINDOW_BYTES / FILE_CHUNK_BYTES + 1));
  });

  it('removes what arrived when a file is cancelled, and goes on with the next', async () => {
    deliver = false;
    sender.add(1, await local('big.bin', randomBytes(FILE_WINDOW_BYTES * 4)));
    sender.add(2, await local('dropped.txt', 'no'));
    sender.add(3, await local('next.txt', 'yes'));
    await vi.waitFor(() => expect(messages('offer')).toHaveLength(1));
    deliver = true;
    await receiver.onMessage(toMac[0]);
    await vi.waitFor(async () => expect(await readdir(downloads)).toHaveLength(1));
    sender.cancel(2);
    sender.cancel(1);
    expect(await settled(1)).toMatchObject({ reason: 'cancelled' });
    expect(await settled(2)).toMatchObject({ reason: 'cancelled' });
    expect(await settled(3)).toMatchObject({ savedAs: 'next.txt', state: 'done' });
    expect(await readdir(downloads)).toEqual(['next.txt']);
  });

  it('leaves no partial file when the session ends midway', async () => {
    await receiver.onMessage(JSON.stringify({ id: 1, name: 'a.bin', size: 10, t: 'offer' }));
    await receiver.onMessage(Buffer.from('half'));
    expect(await readdir(downloads)).toHaveLength(1);
    receiver.close();
    expect(await readdir(downloads)).toEqual([]);
  });

  it('fails what is unsent when the session ends', async () => {
    deliver = false;
    sender.add(1, await local('a.txt', 'x'));
    sender.add(2, await local('b.txt', 'x'));
    await vi.waitFor(() => expect(messages('offer')).toHaveLength(1));
    sender.close();
    expect(await settled(1)).toMatchObject({ reason: 'ended' });
    expect(await settled(2)).toMatchObject({ reason: 'ended' });
  });

  it('says why a folder, a missing file or an outdated Mac cannot take part', async () => {
    sender.add(1, root);
    sender.add(2, path.join(root, 'gone.txt'));
    expect(await settled(1)).toMatchObject({ reason: 'folder' });
    expect(await settled(2)).toMatchObject({ reason: 'unreadable' });
    const seen: FileTransferUpdate[] = [];
    const send = vi.fn();
    const outdated = new FileSender({
      available: () => false,
      onUpdate: (update) => seen.push(update),
      send,
    });
    outdated.add(3, await local('a.txt', 'x'));
    await vi.waitFor(() => expect(seen).toMatchObject([{ id: 3, reason: 'outdated' }]));
    expect(send).not.toHaveBeenCalled();
  });

  it('gives up on a file that shrinks while it is read', async () => {
    const file = await local('log.txt', randomBytes(FILE_WINDOW_BYTES * 2));
    deliver = false;
    sender.add(1, file);
    await vi.waitFor(() => expect(messages('offer')).toHaveLength(1));
    await truncate(file, 10);
    sender.onMessage(JSON.stringify({ id: 1, t: 'accept' }));
    expect(await settled(1)).toMatchObject({ reason: 'unreadable' });
    expect(messages('cancel')).toHaveLength(1);
  });

  it('tells a denied downloads folder from other write failures', async () => {
    await mkdir(downloads);
    await chmod(downloads, 0o500);
    sender.add(1, await local('a.txt', 'x'));
    expect(await settled(1)).toMatchObject({ reason: 'downloads_denied' });
    await chmod(downloads, 0o700);
  });

  it('shows only files it saved, and only while the desktop is allowed', async () => {
    sender.add(1, await local('a.txt', 'x'));
    await settled(1);
    sender.reveal(9);
    sender.reveal(1);
    await vi.waitFor(() => expect(revealed).toEqual([path.join(downloads, 'a.txt')]));
    allowed = false;
    await receiver.onMessage(JSON.stringify({ id: 1, t: 'reveal' }));
    expect(revealed).toHaveLength(1);
  });
});
