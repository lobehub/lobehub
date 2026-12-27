import { EventEmitter } from 'node:events';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OtaHandover, type OtaHandoverOptions, type Successor } from './otaHandover';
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

/** A daemon process that runs until it is killed or `exit` is called. */
class FakeDaemon extends EventEmitter {
  exitCode: number | null = null;
  readonly pid = 4242;
  signalCode: NodeJS.Signals | null = null;
  readonly kill = vi.fn((signal: NodeJS.Signals) => {
    this.signalCode = signal;
    queueMicrotask(() => this.emit('exit'));
    return true;
  });

  exit(code: number) {
    this.exitCode = code;
    this.emit('exit');
  }
}

const setup = (overrides: Partial<OtaHandoverOptions> = {}) => {
  const state = { connected: true, next: '1.1.0' as string | undefined, terminals: 0 };
  const work = new WorkQueue({
    'agent run': () => 0,
    'shell': () => 0,
    'terminal': () => state.terminals,
    'tunnel': () => 0,
  });
  const next = new FakeDaemon();
  const options = {
    currentVersion: '1.0.0',
    entry,
    executable: process.execPath,
    isConnected: () => state.connected,
    isDaemonConnected: vi.fn(() => false),
    log: vi.fn(),
    onKept: vi.fn(),
    onTakenOver: vi.fn(),
    otaRoot: root,
    readVersion: vi.fn(async () => state.next),
    recordDaemon: vi.fn(),
    startDaemon: vi.fn(async (onSpawn: (daemon: Successor) => void) => {
      onSpawn(next as unknown as Successor);
    }),
    takeoverTimeoutMs: 10,
    work,
    ...overrides,
  };
  return { handover: new OtaHandover(options), next, options, state, work };
};

describe('OtaHandover', () => {
  it('starts the next daemon only once the work queue is empty', async () => {
    const { handover, options, state, work } = setup({
      startDaemon: vi.fn(() => new Promise<void>(() => {})),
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
  });

  it('hands the pid file over once the next daemon has the connection', async () => {
    const { handover, next, options } = setup({ takeoverTimeoutMs: 60_000 });
    void handover.tick();
    await vi.waitFor(() => expect(options.startDaemon).toHaveBeenCalledTimes(1));
    // Until then a stop has to reach the daemon that is connected.
    expect(options.recordDaemon).not.toHaveBeenCalled();

    expect(handover.onReplaced()).toBe('successor');
    expect(options.recordDaemon).toHaveBeenCalledWith(next.pid);

    // This process exits now; that must not take the next daemon with it.
    handover.stop();
    expect(next.kill).not.toHaveBeenCalled();
  });

  it('kills the next daemon when this one is stopped during the switch', async () => {
    const { handover, next, options } = setup({ takeoverTimeoutMs: 60_000 });
    void handover.tick();
    await vi.waitFor(() => expect(options.startDaemon).toHaveBeenCalledTimes(1));

    handover.stop();
    expect(next.kill).toHaveBeenCalledWith('SIGKILL');
    expect(options.recordDaemon).not.toHaveBeenCalled();
  });

  it('keeps the connection and skips the version when the next daemon never takes over', async () => {
    const { handover, next, options, work } = setup();
    await handover.tick();

    expect(next.kill).toHaveBeenCalledWith('SIGKILL');
    expect(options.onKept).toHaveBeenCalledTimes(1);
    expect(work.closed).toBe(false);

    await handover.tick();
    expect(options.startDaemon).toHaveBeenCalledTimes(1);
  });

  it('leaves a next daemon alone that has the connection when no close arrived', async () => {
    const { handover, next, options, work } = setup();
    options.isDaemonConnected.mockReturnValue(true);
    await handover.tick();

    expect(options.isDaemonConnected).toHaveBeenCalledWith(next.pid);
    expect(options.onTakenOver).toHaveBeenCalledTimes(1);
    expect(next.kill).not.toHaveBeenCalled();
    expect(work.closed).toBe(true);
    expect(handover.onReplaced()).toBe('successor');
  });

  it('opens the queue again even when the status cannot be written', async () => {
    const { handover, options, work } = setup();
    options.onKept.mockImplementation(() => {
      throw new Error('ENOSPC');
    });
    await handover.tick();
    expect(work.closed).toBe(false);
  });

  it('starts no daemon when it is stopped while the version is read', async () => {
    const { handover, options, work } = setup();
    options.readVersion.mockImplementation(async () => {
      handover.stop();
      return '1.1.0';
    });
    await handover.tick();
    expect(options.startDaemon).not.toHaveBeenCalled();
    expect(work.closed).toBe(false);
  });

  it('goes on at once when the next daemon dies after its preflight', async () => {
    const { handover, next, options, work } = setup({ takeoverTimeoutMs: 60_000 });
    const tick = handover.tick();
    await vi.waitFor(() => expect(work.closed).toBe(true));
    next.exit(1);
    await tick;

    expect(work.closed).toBe(false);
    expect(options.onKept).toHaveBeenCalledTimes(1);
    expect(next.kill).not.toHaveBeenCalled();
    expect(options.log).toHaveBeenLastCalledWith(
      'Kept CLI 1.0.0; switching to 1.1.0 failed: the next daemon exited',
    );
  });

  it('keeps the connection and kills the next daemon when its preflight times out', async () => {
    const next = new FakeDaemon();
    const { handover, options, work } = setup({
      startDaemon: vi.fn(async (onSpawn: (daemon: Successor) => void) => {
        onSpawn(next as unknown as Successor);
        throw new Error('Daemon startup timed out.');
      }),
    });
    await handover.tick();

    expect(next.kill).toHaveBeenCalledWith('SIGKILL');
    expect(work.closed).toBe(false);
    expect(options.log).toHaveBeenLastCalledWith(
      'Kept CLI 1.0.0; switching to 1.1.0 failed: Daemon startup timed out.',
    );
  });

  it('takes the connection back from a next daemon that got it and failed', async () => {
    const { handover } = setup();
    expect(handover.onReplaced()).toBe('other');
    await handover.tick();
    // The gateway reports the takeover after the next daemon is already gone.
    expect(handover.onReplaced()).toBe('failed-successor');
  });

  it('reads the version again after a read that failed', async () => {
    const { handover, options } = setup();
    options.readVersion.mockRejectedValueOnce(new Error('timed out'));
    await handover.tick();
    expect(options.startDaemon).not.toHaveBeenCalled();

    await handover.tick();
    expect(options.startDaemon).toHaveBeenCalledTimes(1);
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
