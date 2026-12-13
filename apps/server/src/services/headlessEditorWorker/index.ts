import { existsSync } from 'node:fs';

import { HEADLESS_EDITOR_WORKER_PATH_ENV, resolveHeadlessEditorWorkerPath } from './artifact';
import type { HeadlessEditorPool } from './pool';
import { createHeadlessEditorPool } from './pool';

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

let pool: { path: string; pool: HeadlessEditorPool } | undefined;

/**
 * The process-wide pool, or `undefined` when the worker artifact is not there (a dev server
 * started without `build:file-parse-worker`, a custom image that did not copy it, a unit test).
 * Callers then convert on the request thread as before, without a time limit; that is reported
 * once per process.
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

  if (pool?.path !== workerPath) {
    const previous = pool?.pool;
    pool = {
      path: workerPath,
      pool: createHeadlessEditorPool({ timeoutMs: HEADLESS_EDITOR_TIMEOUT_MS, workerPath }),
    };
    void previous?.close();
  }

  return pool.pool;
};

/** Reports, once per process, that threads cannot be started and conversions stay in-process. */
export const reportHeadlessEditorWorkerStartFailure = (error: unknown) =>
  reportOnce(
    'start',
    '[headless-editor] Could not start the worker; converting documents on the main thread without a time limit.',
    error,
  );
