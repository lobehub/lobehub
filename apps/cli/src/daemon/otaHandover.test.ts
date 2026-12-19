import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OtaHandover, type OtaHandoverOptions } from './otaHandover';

let root: string;
let entry: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'cli-ota-handover-'));
  entry = path.join(root, 'entry.mjs');
  await writeFile(entry, '');
  await writeFile(path.join(root, 'pointer.json'), '{}');
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const touchPointer = async (seconds: number) => {
  const at = new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
  await utimes(path.join(root, 'pointer.json'), at, at);
};

const setup = (overrides: Partial<OtaHandoverOptions> = {}) => {
  let locked = false;
  const state = { connected: true, idle: true, next: '1.1.0' as string | undefined };
  const options = {
    abandon: vi.fn(async () => {}),
    currentVersion: '1.0.0',
    entry,
    executable: process.execPath,
    isConnected: () => state.connected,
    isIdle: () => state.idle,
    lock: vi.fn(() => {
      if (locked) return false;
      locked = true;
      return true;
    }),
    log: vi.fn(),
    otaRoot: root,
    readVersion: vi.fn(async () => state.next),
    startDaemon: vi.fn(async () => 4242),
    takeoverTimeoutMs: 10,
    unlock: vi.fn(() => {
      locked = false;
    }),
    ...overrides,
  };
  return { handover: new OtaHandover(options), options, state };
};

describe('OtaHandover', () => {
  it('starts the next daemon once the connection is idle', async () => {
    const { handover, options, state } = setup({
      startDaemon: vi.fn(() => new Promise<number>(() => {})),
    });
    state.idle = false;

    await handover.tick();
    expect(options.startDaemon).not.toHaveBeenCalled();
    expect(options.readVersion).toHaveBeenCalledTimes(1);

    state.idle = true;
    void handover.tick();
    await vi.waitFor(() => expect(options.startDaemon).toHaveBeenCalledTimes(1));
    expect(options.lock).toHaveBeenCalled();
    expect(handover.inHandover).toBe(true);
    // The pointer did not move, so the version is not read again.
    expect(options.readVersion).toHaveBeenCalledTimes(1);
  });

  it('stays on this version when a fresh call would run the same one', async () => {
    const { handover, options, state } = setup();
    state.next = '1.0.0';
    await handover.tick();
    expect(options.startDaemon).not.toHaveBeenCalled();
  });

  it('waits while disconnected or while a request holds the gate', async () => {
    const lock = vi.fn(() => false);
    const { handover, options, state } = setup({ lock });
    state.connected = false;
    await handover.tick();
    expect(lock).not.toHaveBeenCalled();

    state.connected = true;
    await handover.tick();
    expect(lock).toHaveBeenCalledTimes(1);
    expect(options.startDaemon).not.toHaveBeenCalled();
    expect(handover.inHandover).toBe(false);
  });

  it('keeps the connection and skips the version when the next daemon never takes over', async () => {
    const { handover, options } = setup();
    await handover.tick();

    expect(options.startDaemon).toHaveBeenCalledTimes(1);
    expect(options.abandon).toHaveBeenCalledWith(4242);
    expect(options.unlock).toHaveBeenCalledTimes(1);
    expect(handover.inHandover).toBe(false);

    await handover.tick();
    expect(options.startDaemon).toHaveBeenCalledTimes(1);
  });

  it('keeps the connection when the next daemon fails to start', async () => {
    const { handover, options } = setup({
      startDaemon: vi.fn(async () => {
        throw new Error('Daemon startup timed out.');
      }),
    });
    await handover.tick();

    expect(options.abandon).toHaveBeenCalledWith(undefined);
    expect(options.unlock).toHaveBeenCalledTimes(1);
    expect(options.log).toHaveBeenLastCalledWith(
      'Kept CLI 1.0.0; switching to 1.1.0 failed: Daemon startup timed out.',
    );
  });

  it('tries a newer install after a failed one', async () => {
    const { handover, options, state } = setup();
    await touchPointer(1);
    await handover.tick();
    expect(options.startDaemon).toHaveBeenCalledTimes(1);

    state.next = '1.2.0';
    await touchPointer(2);
    await handover.tick();
    expect(options.startDaemon).toHaveBeenCalledTimes(2);
  });
});
