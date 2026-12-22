import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OtaHandover, type OtaHandoverOptions } from './otaHandover';
import { WorkQueue } from './workQueue';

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
  const state = { connected: true, next: '1.1.0' as string | undefined, terminals: 0 };
  const work = new WorkQueue({
    'agent run': () => 0,
    'shell': () => 0,
    'terminal': () => state.terminals,
    'tunnel': () => 0,
  });
  const options = {
    abandon: vi.fn(async () => {}),
    currentVersion: '1.0.0',
    entry,
    executable: process.execPath,
    isConnected: () => state.connected,
    log: vi.fn(),
    otaRoot: root,
    readVersion: vi.fn(async () => state.next),
    startDaemon: vi.fn(async () => 4242),
    takeoverTimeoutMs: 10,
    work,
    ...overrides,
  };
  return { handover: new OtaHandover(options), options, state, work };
};

describe('OtaHandover', () => {
  it('starts the next daemon only once the work queue is empty', async () => {
    const { handover, options, state, work } = setup({
      startDaemon: vi.fn(() => new Promise<number>(() => {})),
    });
    const endExecSession = work.hold('exec session');
    state.terminals = 1;

    await handover.tick();
    await handover.tick();
    expect(options.startDaemon).not.toHaveBeenCalled();
    expect(work.closed).toBe(false);
    expect(options.readVersion).toHaveBeenCalledTimes(1);
    // Said once, not on every check.
    expect(
      options.log.mock.calls.filter(
        ([line]) => line === 'CLI 1.1.0 waits for: exec session, terminal.',
      ),
    ).toHaveLength(1);

    endExecSession();
    await handover.tick();
    expect(options.startDaemon).not.toHaveBeenCalled();

    state.terminals = 0;
    void handover.tick();
    await vi.waitFor(() => expect(options.startDaemon).toHaveBeenCalledTimes(1));
    expect(handover.inHandover).toBe(true);
    await expect(work.run('request', async () => 'ran')).rejects.toThrow('updating or restarting');
    // The pointer did not move, so the version is not read again.
    expect(options.readVersion).toHaveBeenCalledTimes(1);
  });

  it('stays on this version when a fresh call would run the same one', async () => {
    const { handover, options, state } = setup();
    state.next = '1.0.0';
    await handover.tick();
    expect(options.startDaemon).not.toHaveBeenCalled();
  });

  it('waits while disconnected or while a restart already closed the queue', async () => {
    const { handover, options, state, work } = setup();
    state.connected = false;
    await handover.tick();
    expect(work.closed).toBe(false);

    state.connected = true;
    work.close();
    await handover.tick();
    expect(options.startDaemon).not.toHaveBeenCalled();
    expect(handover.inHandover).toBe(false);
  });

  it('keeps the connection and skips the version when the next daemon never takes over', async () => {
    const { handover, options, work } = setup();
    await handover.tick();

    expect(options.startDaemon).toHaveBeenCalledTimes(1);
    expect(options.abandon).toHaveBeenCalledWith(4242);
    expect(work.closed).toBe(false);
    expect(handover.inHandover).toBe(false);

    await handover.tick();
    expect(options.startDaemon).toHaveBeenCalledTimes(1);
  });

  it('keeps the connection when the next daemon fails to start', async () => {
    const { handover, options, work } = setup({
      startDaemon: vi.fn(async () => {
        throw new Error('Daemon startup timed out.');
      }),
    });
    await handover.tick();

    expect(options.abandon).toHaveBeenCalledWith(undefined);
    expect(work.closed).toBe(false);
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
