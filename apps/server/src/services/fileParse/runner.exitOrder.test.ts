import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileParseJob } from './protocol';

// The event order "deadline passed, kill() called, a message still arrives, then exit" cannot
// be produced deterministically with a real child (kill() usually drops the pending
// message). The real-child behaviour is covered in runner.test.ts; this pins the ordering rule.
class FakeWorker extends EventEmitter {
  static instances: FakeWorker[] = [];
  kill = vi.fn();
  send = vi.fn();
  stderr = new PassThrough();
  constructor() {
    super();
    FakeWorker.instances.push(this);
  }
}

vi.mock('node:child_process', async (original) => ({
  ...(await original<object>()),
  fork: () => new FakeWorker(),
}));
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  access: async () => {},
}));
// The worker is created once the (async) artifact check has passed.
const nextWorker = async () => {
  await vi.advanceTimersByTimeAsync(0);
  return FakeWorker.instances[0];
};

const job = { filePath: '/tmp/a.txt', kind: 'file', mode: 'file' } as FileParseJob;

describe('createFileParseRunner exit ordering', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWorker.instances = [];
  });
  afterEach(() => vi.useRealTimers());

  it('rejects with TIMEOUT when a result message arrives after the deadline, before the exit', async () => {
    const { createFileParseRunner } = await import('./runner');
    const runner = createFileParseRunner({
      parseTimeoutMs: 100,
      workerPath: () => '/x/worker.mjs',
    });

    const outcome = runner.run(job).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    const worker = await nextWorker();

    await vi.advanceTimersByTimeAsync(150);
    expect(worker.kill).toHaveBeenCalledTimes(1);
    // Late message from the dying child, then the exit.
    worker.emit('message', { type: 'result', value: { content: 'late' } });
    expect(runner.stats().active).toBe(1);
    worker.emit('close', 1);

    expect(await outcome).toMatchObject({ error: { code: 'TIMEOUT' } });
    expect(runner.stats()).toEqual({ active: 0, queued: 0 });
  });

  it('settles nothing before the exit even when the result message is already in', async () => {
    const { createFileParseRunner } = await import('./runner');
    const runner = createFileParseRunner({ workerPath: () => '/x/worker.mjs' });
    let settled = false;
    const outcome = runner.run(job).finally(() => (settled = true));
    const worker = await nextWorker();

    worker.emit('message', { type: 'result', value: 'ok' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toBe(false);

    worker.emit('close', 0);
    await expect(outcome).resolves.toBe('ok');
  });

  it('releases the slot on spawn failure without an exit event', async () => {
    const { createFileParseRunner } = await import('./runner');
    const runner = createFileParseRunner({ workerPath: () => '/x/worker.mjs' });
    const outcome = runner.run(job).catch((error) => error);
    const worker = await nextWorker();
    worker.emit('error', new Error('spawn EAGAIN'));
    worker.emit('close', -1, null);
    expect(await outcome).toMatchObject({ code: 'START_FAILED' });
    expect(runner.stats()).toEqual({ active: 0, queued: 0 });
  });

  it('does not infer OOM from a signal alone', async () => {
    const { createFileParseRunner } = await import('./runner');
    const runner = createFileParseRunner({ workerPath: () => '/x/worker.mjs' });
    const outcome = runner.run(job).catch((error) => error);
    const worker = await nextWorker();
    worker.emit('close', null, 'SIGSEGV');
    expect(await outcome).toMatchObject({ code: 'WORKER_FAILED' });
  });

  it('recognizes fatal OOM across stderr chunks even after a signal exit', async () => {
    const { createFileParseRunner } = await import('./runner');
    const runner = createFileParseRunner({ workerPath: () => '/x/worker.mjs' });
    const outcome = runner.run(job).catch((error) => error);
    const worker = await nextWorker();
    worker.stderr.write('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap ');
    worker.emit('exit', null, 'SIGSEGV');
    expect(runner.stats().active).toBe(1);
    worker.stderr.end('out of memory');
    worker.emit('close', null, 'SIGSEGV');
    expect(await outcome).toMatchObject({ code: 'OUT_OF_MEMORY' });
  });
});
