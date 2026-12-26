import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { FileTransferUpdate } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileWire } from '../protocol';
import { type DropOutcome, FileReceiver } from '../receiver';
import { FileSender } from '../sender';

describe('dropping sent files into the app under the pointer', () => {
  let root: string;
  let downloads: string;
  let allowed: boolean;
  let updates: FileTransferUpdate[];
  let toMac: FileWire[];
  let place: ReturnType<
    typeof vi.fn<(files: string[], point: { x: number; y: number }) => Promise<DropOutcome>>
  >;
  let receiver: FileReceiver;
  let sender: FileSender;

  const connect = (withPlace: boolean) => {
    receiver = new FileReceiver({
      allowed: () => allowed,
      directory: downloads,
      place: withPlace ? place : undefined,
      reveal: () => {},
      send: (wire) => sender.onMessage(wire),
    });
    sender = new FileSender({
      available: () => true,
      now: () => Infinity,
      onUpdate: (update) => updates.push(update),
      send: (wire) => {
        toMac.push(wire);
        void receiver.onMessage(wire);
      },
    });
  };

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'lobe-place-'));
    downloads = path.join(root, 'Downloads');
    allowed = true;
    updates = [];
    toMac = [];
    place = vi.fn(async () => ({ app: 'Telegram', dropped: true }));
    connect(true);
  });
  afterEach(async () => {
    sender.close();
    receiver.close();
    await rm(root, { force: true, recursive: true });
  });

  const local = async (name: string, content: string) => {
    const file = path.join(root, name);
    await writeFile(file, content);
    return file;
  };
  const latest = (id: number) => updates.findLast((update) => update.id === id);
  const sent = (t: string) =>
    toMac.filter((wire) => typeof wire === 'string' && JSON.parse(wire).t === t);

  it('drops a whole batch at once, where it was let go, after every file is saved', async () => {
    sender.add(1, await local('a.txt', 'a'), 7);
    sender.add(2, await local('b.txt', 'b'), 7);
    sender.place(7, { x: 0.5, y: 0.25 });
    await vi.waitFor(() => {
      expect(latest(1)).toEqual({ id: 1, placedIn: 'Telegram', savedAs: 'a.txt', state: 'done' });
      expect(latest(2)).toEqual({ id: 2, placedIn: 'Telegram', savedAs: 'b.txt', state: 'done' });
    });
    expect(place).toHaveBeenCalledTimes(1);
    expect(place).toHaveBeenCalledWith(
      [path.join(downloads, 'a.txt'), path.join(downloads, 'b.txt')],
      { x: 0.5, y: 0.25 },
    );
  });

  it('leaves the files in Downloads when nothing under the pointer takes them', async () => {
    place.mockResolvedValue({ dropped: false });
    sender.add(1, await local('a.txt', 'a'), 3);
    sender.place(3, { x: 0.1, y: 0.1 });
    await vi.waitFor(() => expect(place).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(latest(1)).toEqual({ id: 1, savedAs: 'a.txt', state: 'done' });
    expect(await readdir(downloads)).toEqual(['a.txt']);
  });

  it('drops only the files that made it, and nothing when none did', async () => {
    sender.add(1, root, 4);
    sender.add(2, await local('ok.txt', 'ok'), 4);
    sender.place(4, { x: 0.5, y: 0.5 });
    sender.add(3, root, 5);
    sender.place(5, { x: 0.5, y: 0.5 });
    sender.add(6, await local('after.txt', 'x'));
    await vi.waitFor(() => expect(latest(6)).toMatchObject({ state: 'done' }));
    await vi.waitFor(() => expect(latest(2)).toMatchObject({ placedIn: 'Telegram' }));
    expect(place).toHaveBeenCalledTimes(1);
    expect(place.mock.calls[0][0]).toEqual([path.join(downloads, 'ok.txt')]);
    expect(sent('place')).toHaveLength(1);
  });

  it('does not drop for a viewer that may no longer use the desktop', async () => {
    sender.add(1, await local('a.txt', 'a'), 2);
    await vi.waitFor(() => expect(latest(1)).toMatchObject({ state: 'done' }));
    allowed = false;
    sender.place(2, { x: 0.5, y: 0.5 });
    await vi.waitFor(() => expect(sent('place')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(place).not.toHaveBeenCalled();
    expect(latest(1)).toEqual({ id: 1, savedAs: 'a.txt', state: 'done' });
  });

  it('keeps sending to a Mac that cannot drop, which saves to Downloads as before', async () => {
    sender.close();
    receiver.close();
    connect(false);
    sender.add(1, await local('a.txt', 'a'), 1);
    sender.place(1, { x: 0.5, y: 0.5 });
    sender.add(2, await local('b.txt', 'b'));
    await vi.waitFor(() => expect(latest(2)).toMatchObject({ state: 'done' }));
    expect(latest(1)).toEqual({ id: 1, savedAs: 'a.txt', state: 'done' });
  });
});
