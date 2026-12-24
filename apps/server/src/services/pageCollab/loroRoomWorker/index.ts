import { existsSync } from 'node:fs';

import { withHeadlessEditorLock } from '@/server/services/agentDocuments/headlessEditor';
import type { HeadlessEditorPool } from '@/server/services/headlessEditorWorker/pool';
import { createHeadlessEditorPool } from '@/server/services/headlessEditorWorker/pool';
import { isHeadlessEditorUnavailableError } from '@/server/services/headlessEditorWorker/protocol';

import { LORO_ROOM_WORKER_PATH_ENV, resolveLoroRoomWorkerPath } from './artifact';
import type { LoroRoomJob, LoroRoomJobResult, LoroRoomJobResults } from './jobs';

export type { LoroRoomJob, LoroRoomJobResult, LoroRoomJobResults } from './jobs';

export type LoroRoomWorkerPool = HeadlessEditorPool<LoroRoomJob, LoroRoomJobResults>;

/**
 * One job per thread: the thread is terminated after its job, so the WebAssembly memory the job
 * grew is released instead of kept by a long-lived thread. Two at a time bounds the memory held
 * by Loro work to two pages. A 10 MiB page seeds or projects in a few seconds; the deadline leaves
 * a loaded server room for that and covers the thread start (the bundle carries the editor and
 * Loro's WebAssembly).
 */
const LORO_ROOM_POOL_OPTIONS = {
  maxJobsPerWorker: 1,
  maxOldGenerationSizeMb: 1024,
  maxQueue: 32,
  maxWorkers: 2,
  timeoutMs: 60_000,
} as const;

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
 * Runs a Loro seed build or projection on a disposable worker thread. A job past its deadline,
 * or a thread that crashes or runs out of memory, rejects with `HeadlessEditorUnavailableError`;
 * nothing is retried here. Without the artifact, or when no thread can start, the job runs on
 * this thread under the headless editor lock.
 */
export const runLoroRoomJob = async <J extends LoroRoomJob>(
  job: J,
): Promise<LoroRoomJobResult<J['kind']>> => {
  const pool = getLoroRoomWorkerPool();
  if (pool) {
    try {
      return await pool.run(job);
    } catch (error) {
      if (!isHeadlessEditorUnavailableError(error) || error.reason !== 'start_failed') throw error;
      reportOnce(
        'start',
        '[loro-room] Could not start the worker; running Loro room jobs on the main thread.',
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
