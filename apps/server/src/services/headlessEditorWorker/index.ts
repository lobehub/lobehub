import { existsSync } from 'node:fs';

import { AgentDocumentEditRejectedError } from '@/server/services/agentDocuments/editRejectedError';

import { HEADLESS_EDITOR_WORKER_PATH_ENV, resolveHeadlessEditorWorkerPath } from './artifact';
import type { HeadlessEditorPool } from './pool';
import { createHeadlessEditorPool } from './pool';
import { HeadlessEditorUnavailableError } from './protocol';

export type { HeadlessEditorPool, HeadlessEditorPoolRunOptions } from './pool';
export type { HeadlessEditorUnavailableReason } from './protocol';
export { HeadlessEditorUnavailableError, isHeadlessEditorUnavailableError } from './protocol';

/**
 * Wall time one conversion may take, waiting for a thread included, before its thread is
 * terminated. A 100,000-character page converts in about a second on an idle core and several
 * times that on a loaded server. Override with `HEADLESS_EDITOR_TIMEOUT` (ms).
 */
export const HEADLESS_EDITOR_TIMEOUT_MS = (() => {
  const value = Number(process.env.HEADLESS_EDITOR_TIMEOUT);
  return Number.isFinite(value) && value > 0 ? value : 30_000;
})();

const reportOnce = (() => {
  const reported = new Set<string>();
  return (key: string, message: string, error?: unknown) => {
    if (reported.has(key)) return;
    reported.add(key);
    console.warn(message, ...(error ? [error] : []));
  };
})();

const SHARED_POOL_KEY = Symbol.for('lobehub.headlessEditor.sharedPool');

type SharedPoolHolder = { [SHARED_POOL_KEY]?: { path: string; pool: HeadlessEditorPool } };

/**
 * Errors keep the classes of the module copy that created the shared pool. Callers in another
 * route bundle check them with `instanceof` against their own copy, so they are rebuilt here.
 */
const toLocalError = (error: unknown): unknown => {
  if (!(error instanceof Error)) return error;
  if (
    error.name === 'HeadlessEditorUnavailableError' &&
    !(error instanceof HeadlessEditorUnavailableError)
  ) {
    const { reason } = error as HeadlessEditorUnavailableError;
    return new HeadlessEditorUnavailableError(reason, error.message, { cause: error.cause });
  }
  if (
    error.name === 'AgentDocumentEditRejectedError' &&
    !(error instanceof AgentDocumentEditRejectedError)
  ) {
    return new AgentDocumentEditRejectedError(error.message);
  }
  return error;
};

/**
 * The process-wide pool, or `undefined` when the worker artifact is not there (a dev server
 * started without `build:file-parse-worker`, a custom image that did not copy it, a unit test).
 * Callers then convert on the request thread as before, without a time limit; that is reported
 * once per process.
 *
 * One pool per OS process, kept on `globalThis`: Next bundles each route separately and dev HMR
 * reloads modules, so a module-level variable would give every copy its own threads and queue.
 */
export const getHeadlessEditorPool = (): HeadlessEditorPool | undefined => {
  const workerPath = resolveHeadlessEditorWorkerPath();

  if (!workerPath || !existsSync(workerPath)) {
    if (workerPath) {
      reportOnce(
        'missing',
        `[headless-editor] Worker not found at ${workerPath}; converting documents on the main thread without a time limit. Build it with \`build:file-parse-worker\` or set ${HEADLESS_EDITOR_WORKER_PATH_ENV}.`,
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
      pool: createHeadlessEditorPool({ timeoutMs: HEADLESS_EDITOR_TIMEOUT_MS, workerPath }),
    };
    holder[SHARED_POOL_KEY] = shared;
    void previous?.close();
  }

  const { pool } = shared;
  return {
    close: pool.close,
    run: (job, options) =>
      pool.run(job, options).catch((error: unknown) => {
        throw toLocalError(error);
      }),
    stats: pool.stats,
  };
};

/** Reports, once per process, that threads cannot be started and conversions stay in-process. */
export const reportHeadlessEditorWorkerStartFailure = (error: unknown) =>
  reportOnce(
    'start',
    '[headless-editor] Could not start the worker; converting documents on the main thread without a time limit.',
    error,
  );
