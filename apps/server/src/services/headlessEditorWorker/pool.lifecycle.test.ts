// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AgentDocumentEditRejectedError } from '@/server/services/agentDocuments/editRejectedError';

import type { HeadlessEditorPool } from './pool';
import { createHeadlessEditorPool } from './pool';
import { HeadlessEditorUnavailableError } from './protocol';

// A stand-in worker that speaks the same protocol, so the pool's queueing, deadlines and thread
// replacement are tested in milliseconds. The real editor worker is covered in `pool.test.ts`.
const FAKE_WORKER = `
import { parentPort, threadId } from 'node:worker_threads';
parentPort.on('message', ({ id, job }) => {
  const content = job.content;
  const reply = () => parentPort.postMessage({ id, type: 'result', value: { content, threadId } });
  if (content === 'spin') {
    const end = Date.now() + 60_000;
    while (Date.now() < end) {}
  }
  if (content === 'exit') process.exit(3);
  if (content === 'reject') {
    return parentPort.postMessage({
      error: { message: 'the editor rejected it', name: 'AgentDocumentEditRejectedError' },
      id,
      type: 'error',
    });
  }
  if (content === 'throw') {
    return parentPort.postMessage({ error: { message: 'bad input', name: 'TypeError' }, id, type: 'error' });
  }
  if (content.startsWith('sleep:')) return void setTimeout(reply, Number(content.slice(6)));
  reply();
});
`;

let dir: string;
let workerPath: string;
let pool: HeadlessEditorPool | undefined;

const markdown = (content: string) => ({ content, kind: 'markdownToSnapshot' }) as const;
const threadOf = async (run: Promise<unknown>) => ((await run) as { threadId: number }).threadId;
const create = (options: Parameters<typeof createHeadlessEditorPool>[0]) => {
  pool = createHeadlessEditorPool(options);
  return pool;
};

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'headless-editor-pool-'));
  workerPath = path.join(dir, 'fakeWorker.mjs');
  await writeFile(workerPath, FAKE_WORKER);
});

afterEach(async () => {
  await pool?.close();
  pool = undefined;
});

afterAll(async () => {
  await rm(dir, { force: true, recursive: true });
});

describe('createHeadlessEditorPool', () => {
  it('runs later jobs on the thread the first one started', async () => {
    const editorPool = create({ workerPath });

    const first = await threadOf(editorPool.run(markdown('a')));
    const second = await threadOf(editorPool.run(markdown('b')));

    expect(second).toBe(first);
    expect(editorPool.stats()).toEqual({ busy: 0, queued: 0, workers: 1 });
  });

  it('replaces a thread after maxJobsPerWorker jobs', async () => {
    const editorPool = create({ maxJobsPerWorker: 2, workerPath });

    const first = await threadOf(editorPool.run(markdown('a')));
    expect(await threadOf(editorPool.run(markdown('b')))).toBe(first);
    expect(await threadOf(editorPool.run(markdown('c')))).not.toBe(first);
  });

  it('runs up to maxWorkers jobs at the same time and queues the rest', async () => {
    const editorPool = create({ maxWorkers: 2, workerPath });

    const runs = [
      editorPool.run(markdown('sleep:100')),
      editorPool.run(markdown('sleep:100')),
      editorPool.run(markdown('sleep:100')),
    ];
    expect(editorPool.stats()).toEqual({ busy: 2, queued: 1, workers: 2 });

    const threads = await Promise.all(runs.map(threadOf));
    expect(new Set(threads).size).toBe(2);
  });

  it('terminates a job that runs past its deadline and keeps serving', async () => {
    const editorPool = create({ workerPath });

    const spinning = editorPool.run(markdown('spin'), { timeoutMs: 200 });
    await expect(spinning).rejects.toBeInstanceOf(HeadlessEditorUnavailableError);
    await expect(spinning).rejects.toMatchObject({ reason: 'timeout' });
    // The thread has exited before the job settled.
    expect(editorPool.stats().workers).toBe(0);

    await expect(editorPool.run(markdown('after'))).resolves.toMatchObject({ content: 'after' });
  });

  it('counts the time spent waiting for a thread against the deadline', async () => {
    const editorPool = create({ maxWorkers: 1, workerPath });

    const busy = editorPool.run(markdown('sleep:500'));
    const waiting = editorPool.run(markdown('late'), { timeoutMs: 100 });

    await expect(waiting).rejects.toMatchObject({ reason: 'timeout' });
    await expect(busy).resolves.toMatchObject({ content: 'sleep:500' });
    expect(editorPool.stats().queued).toBe(0);
  });

  it('refuses a job when the queue is full', async () => {
    const editorPool = create({ maxQueue: 1, maxWorkers: 1, workerPath });

    const running = editorPool.run(markdown('sleep:100'));
    const queued = editorPool.run(markdown('queued'));

    await expect(editorPool.run(markdown('refused'))).rejects.toMatchObject({
      reason: 'queue_full',
    });
    await expect(Promise.all([running, queued])).resolves.toHaveLength(2);
  });

  it('rejects the job of a thread that exits without an answer, then starts a new one', async () => {
    const editorPool = create({ workerPath });

    await expect(editorPool.run(markdown('exit'))).rejects.toMatchObject({
      reason: 'worker_failed',
    });
    await expect(editorPool.run(markdown('after'))).resolves.toMatchObject({ content: 'after' });
  });

  it('keeps the meaning of errors the conversion itself throws', async () => {
    const editorPool = create({ workerPath });

    const rejected = editorPool.run(markdown('reject'));
    await expect(rejected).rejects.toBeInstanceOf(AgentDocumentEditRejectedError);
    await expect(rejected).rejects.toThrow('the editor rejected it');

    const thrown = await editorPool.run(markdown('throw')).catch((error) => error);
    expect(thrown).not.toBeInstanceOf(HeadlessEditorUnavailableError);
    expect(thrown).toMatchObject({ message: 'bad input', name: 'TypeError' });

    // A failed conversion does not cost the thread.
    expect(editorPool.stats().workers).toBe(1);
  });

  it('rejects running and waiting jobs when closed', async () => {
    const editorPool = create({ maxWorkers: 1, workerPath });

    const running = editorPool.run(markdown('sleep:1000')).catch((error) => error);
    const waiting = editorPool.run(markdown('waiting')).catch((error) => error);
    await editorPool.close();

    expect(await running).toBeInstanceOf(HeadlessEditorUnavailableError);
    expect(await waiting).toBeInstanceOf(HeadlessEditorUnavailableError);
    await expect(editorPool.run(markdown('closed'))).rejects.toBeInstanceOf(
      HeadlessEditorUnavailableError,
    );
  });
});
