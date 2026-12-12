import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import type * as os from 'node:os';
import { PassThrough, Writable } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { spawnAgent } from './spawnAgent';

let nextFakeProc: any = null;

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof childProcess>('node:child_process');
  return { ...actual, spawn: vi.fn(() => nextFakeProc) };
});

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => 'linux') };
});

const createProc = (stdin: unknown) => {
  const proc = new EventEmitter() as any;
  proc.stdin = stdin;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.pid = 4321;
  proc.kill = vi.fn(() => {
    setImmediate(() => {
      proc.stdout.end();
      proc.stderr.end();
      proc.emit('exit', null, 'SIGTERM');
    });
    return true;
  });
  return proc;
};

const imagePrompt = [
  { text: 'look', type: 'text' as const },
  { source: { type: 'url' as const, url: 'https://example.test/a.png' }, type: 'image' as const },
];

/** A fetcher that never answers and ignores its abort signal: a stuck host. */
const stuckFetcher = (() => new Promise(() => {})) as unknown as typeof fetch;

afterEach(() => {
  nextFakeProc = null;
});

describe('spawnAgent start-up cancellation', () => {
  it('stops the Claude Code child started during an image download, and never writes the prompt', async () => {
    const write = vi.fn((_chunk: string, cb?: () => void) => cb?.());
    const proc = createProc({ end: vi.fn(), on: vi.fn(), once: vi.fn(), write });
    nextFakeProc = proc;
    const abort = new AbortController();

    const started = spawnAgent({
      agentType: 'claude-code',
      detached: false,
      inputOptions: { fetcher: stuckFetcher },
      operationId: 'op-1',
      prompt: imagePrompt,
      signal: abort.signal,
    });
    const outcome = started.then(
      () => 'resolved',
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(proc.kill).not.toHaveBeenCalled();

    abort.abort(new Error('cancelled'));

    expect(await outcome).toMatchObject({ message: 'cancelled' });
    expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
    expect(write).not.toHaveBeenCalled();
  });

  it('does not hang a cancel on a download that never settles, and times such a download out', async () => {
    const proc = createProc({ end: vi.fn(), on: vi.fn(), once: vi.fn(), write: vi.fn() });
    nextFakeProc = proc;

    await expect(
      spawnAgent({
        agentType: 'claude-code',
        detached: false,
        inputOptions: { fetchTimeoutMs: 30, fetcher: stuckFetcher },
        operationId: 'op-1',
        prompt: imagePrompt,
      }),
    ).rejects.toThrow();
    expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('survives a child that closes stdin before the prompt is written (EPIPE)', async () => {
    const stdin = new Writable({
      write(_chunk, _encoding, callback) {
        callback(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      },
    });
    const proc = createProc(stdin);
    nextFakeProc = proc;

    const handle = await spawnAgent({
      agentType: 'claude-code',
      detached: false,
      operationId: 'op-1',
      prompt: 'hello',
    });
    // Without an `error` listener the failed write is an uncaught exception.
    expect(stdin.listenerCount('error')).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    handle.kill('SIGTERM');
  });

  it('skips the prompt write when stdin is already destroyed', async () => {
    const stdin = new Writable({ write: (_c, _e, cb) => cb() });
    const write = vi.spyOn(stdin, 'write');
    stdin.destroy();
    nextFakeProc = createProc(stdin);

    await spawnAgent({
      agentType: 'claude-code',
      detached: false,
      operationId: 'op-1',
      prompt: 'hello',
    });
    expect(write).not.toHaveBeenCalled();
  });
});

describe('spawnAgent start-up cancellation of a detached group', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('SIGKILLs the group when the leader exits on SIGTERM but a child ignores it', async () => {
    // Group member that ignores SIGTERM: alive until it receives SIGKILL.
    let childAlive = true;
    const processKill = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: string | number,
    ) => {
      if (pid !== -4321) throw new Error(`unexpected pid ${pid}`);
      if (signal === 'SIGKILL') childAlive = false;
      if (signal === 0 && !childAlive) {
        throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
      }
      return true;
    }) as typeof process.kill);
    const proc = createProc({ end: vi.fn(), on: vi.fn(), once: vi.fn(), write: vi.fn() });
    proc.exitCode = null;
    proc.signalCode = null;
    // The leader dies on SIGTERM; `process.kill(-pid, SIGTERM)` is what reaches it.
    processKill.mockImplementationOnce(() => {
      setImmediate(() => {
        proc.exitCode = null;
        proc.signalCode = 'SIGTERM';
        proc.stdout.end();
        proc.stderr.end();
        proc.emit('exit', null, 'SIGTERM');
      });
      return true;
    });
    nextFakeProc = proc;
    const abort = new AbortController();

    const outcome = spawnAgent({
      agentType: 'claude-code',
      detached: true,
      inputOptions: { fetcher: stuckFetcher },
      operationId: 'op-group',
      prompt: imagePrompt,
      signal: abort.signal,
    }).then(
      () => 'resolved',
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    abort.abort(new Error('cancelled'));
    // Let the leader die on SIGTERM before the grace period elapses.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(6000);

    expect(await outcome).toMatchObject({ message: 'cancelled' });
    expect(processKill).toHaveBeenCalledWith(-4321, 'SIGKILL');
    expect(childAlive).toBe(false);
  });
});
