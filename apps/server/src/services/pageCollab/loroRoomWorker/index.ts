import { existsSync } from 'node:fs';

import { withHeadlessEditorLock } from '@/server/services/agentDocuments/headlessEditor';
import type { HeadlessEditorPool } from '@/server/services/headlessEditorWorker/pool';
import { createHeadlessEditorPool } from '@/server/services/headlessEditorWorker/pool';
import { isHeadlessEditorUnavailableError } from '@/server/services/headlessEditorWorker/protocol';

import { ROOM_BYTES_PER_BODY_BYTE } from '../roomBytes';
import { LORO_ROOM_WORKER_PATH_ENV, resolveLoroRoomWorkerPath } from './artifact';
import type { LoroRoomJob, LoroRoomJobResult, LoroRoomJobResults } from './jobs';

export type { LoroRoomJob, LoroRoomJobResult, LoroRoomJobResults } from './jobs';

export type LoroRoomWorkerPool = HeadlessEditorPool<LoroRoomJob, LoroRoomJobResults>;

/**
 * One job per thread: the thread is terminated after its job, so the WebAssembly memory the job
 * grew is released instead of kept by a long-lived thread. Two at a time bounds the memory held
 * by Loro work to two pages. Each job has its own deadline ({@link LORO_ROOM_JOB_TIMEOUT_MS}).
 */
const LORO_ROOM_POOL_OPTIONS = {
  maxJobsPerWorker: 1,
  maxOldGenerationSizeMb: 1024,
  maxQueue: 32,
  maxWorkers: 2,
} as const;

/**
 * Pages below this many bytes of editor JSON run on the request thread, as before the worker:
 * starting a thread (about 140 ms, the bundle carries the editor and Loro's WebAssembly) costs
 * as much as the job, and what such a job grows the thread's WebAssembly by is small.
 */
export const LORO_ROOM_IN_PROCESS_MAX_BODY_BYTES = 1024 * 1024;

/**
 * Deadlines inside the room's own: it waits 10 s for a seed and 30 s for a projection, so a job
 * that cannot finish fails here first instead of running on after the room gave up. A 10 MiB page
 * seeds or projects in a few seconds.
 */
export const LORO_ROOM_JOB_TIMEOUT_MS = { loroProject: 25_000, loroSeed: 9000 } as const;

export interface RunLoroRoomJobOptions {
  /**
   * Bytes of the page's editor JSON, when the caller already knows them. A seed otherwise
   * measures its editor data; a projection estimates them from the room state.
   */
  bodyBytes?: number;
  /**
   * Overrides the job's deadline on a worker thread ({@link LORO_ROOM_JOB_TIMEOUT_MS}). For
   * tests on loaded runners, where a cold thread may take longer than a deployment does.
   */
  timeoutMs?: number;
}

const bodyBytesOf = (job: LoroRoomJob, { bodyBytes }: RunLoroRoomJobOptions) => {
  if (bodyBytes !== undefined) return bodyBytes;
  if (job.kind === 'loroSeed') return Buffer.byteLength(JSON.stringify(job.editorData));
  return Math.ceil(job.state.byteLength / ROOM_BYTES_PER_BODY_BYTE);
};

// The pool is full, or cannot start a thread: the job still runs, on this thread.
const RUNS_HERE_INSTEAD: ReadonlySet<string> = new Set(['queue_full', 'start_failed']);

const reportOnce = (() => {
  const reported = new Set<string>();
  return (key: string, message: string, error?: unknown) => {
    if (reported.has(key)) return;
    reported.add(key);
    console.warn(message, ...(error ? [error] : []));
  };
})();

const SHARED_POOL_KEY = Symbol.for('lobehub.loroRoomWorker.sharedPool');

type SharedPoolHolder = { [SHARED_POOL_KEY]?: { path: string; pool: LoroRoomWorkerPool } };

/**
 * The process-wide pool, or `undefined` without the worker artifact (a dev server started
 * without `build:file-parse-worker`, a unit test): jobs then run on the request thread, as before.
 * Kept on `globalThis` so every module copy (route bundles, HMR) shares the same threads.
 */
export const getLoroRoomWorkerPool = (): LoroRoomWorkerPool | undefined => {
  const workerPath = resolveLoroRoomWorkerPath();
  if (!workerPath || !existsSync(workerPath)) {
    if (workerPath) {
      reportOnce(
        'missing',
        `[loro-room] Worker not found at ${workerPath}; running Loro room jobs on the main thread. Build it with \`build:file-parse-worker\` or set ${LORO_ROOM_WORKER_PATH_ENV}.`,
      );
    }
    return undefined;
  }

  const holder = globalThis as SharedPoolHolder;
  let shared = holder[SHARED_POOL_KEY];
  if (shared?.path !== workerPath) {
    const previous = shared?.pool;
    shared = {
      path: workerPath,
      pool: createHeadlessEditorPool<LoroRoomJob, LoroRoomJobResults>({
        ...LORO_ROOM_POOL_OPTIONS,
        workerPath,
      }),
    };
    holder[SHARED_POOL_KEY] = shared;
    void previous?.close();
  }
  return shared.pool;
};

/**
 * Runs a Loro seed build or projection. A page of {@link LORO_ROOM_IN_PROCESS_MAX_BODY_BYTES} or
 * more runs on a disposable worker thread; a job past its deadline, or a thread that crashes or
 * runs out of memory, rejects with `HeadlessEditorUnavailableError`, and nothing is retried
 * here. A shorter page, a deployment without the artifact, and a job the pool cannot take (its
 * queue is full, no thread starts) run on this thread under the headless editor lock.
 */
export const runLoroRoomJob = async <J extends LoroRoomJob>(
  job: J,
  options: RunLoroRoomJobOptions = {},
): Promise<LoroRoomJobResult<J['kind']>> => {
  const pool =
    bodyBytesOf(job, options) >= LORO_ROOM_IN_PROCESS_MAX_BODY_BYTES
      ? getLoroRoomWorkerPool()
      : undefined;
  if (pool) {
    try {
      return await pool.run(job, {
        timeoutMs: options.timeoutMs ?? LORO_ROOM_JOB_TIMEOUT_MS[job.kind],
      });
    } catch (error) {
      if (!isHeadlessEditorUnavailableError(error) || !RUNS_HERE_INSTEAD.has(error.reason)) {
        throw error;
      }
      reportOnce(
        error.reason,
        `[loro-room] The worker could not take a job (${error.reason}); running it on the main thread.`,
        error,
      );
    }
  }
  // Loaded only here: importing loro-crdt instantiates its WebAssembly on this thread.
  const { runLoroRoomJobHere } = await import('./jobs');
  return withHeadlessEditorLock(
    () => runLoroRoomJobHere(job) as Promise<LoroRoomJobResult<J['kind']>>,
  );
};
