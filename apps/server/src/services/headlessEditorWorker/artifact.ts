import path from 'node:path';

/** Explicit path of the built worker (`headlessEditorWorker.mjs`). */
export const HEADLESS_EDITOR_WORKER_PATH_ENV = 'HEADLESS_EDITOR_WORKER_PATH';

/**
 * Where `build:file-parse-worker` writes the headless editor worker, relative to the app root:
 * next to the file-parse worker, so it travels with it (same output directory, same
 * `outputFileTracingIncludes` entry).
 */
const HEADLESS_EDITOR_WORKER_RELATIVE_PATH = 'dist/file-parse-worker/headlessEditorWorker.mjs';

/**
 * Kept in its own module, like the file-parse worker's `artifact.ts`: the thread is started by
 * absolute path, and a path the bundler can partly evaluate at the `new Worker()` call site would
 * make it trace the whole project as the worker's sources.
 *
 * Resolution order: `HEADLESS_EDITOR_WORKER_PATH`, then next to `FILE_PARSE_WORKER_PATH`
 * (deployments whose working directory is not the app root set that one already), then the
 * default location under the working directory.
 *
 * Under Vitest only the explicit path counts: unit tests mock the editor module, and a worker
 * built earlier in the same checkout would run the real editor (from stale sources) behind them.
 */
export const resolveHeadlessEditorWorkerPath = (): string | undefined => {
  const explicit = process.env[HEADLESS_EDITOR_WORKER_PATH_ENV];
  if (explicit) return explicit;
  if (process.env.VITEST) return undefined;

  const fileParseWorker = process.env.FILE_PARSE_WORKER_PATH;
  if (fileParseWorker) {
    return path.join(
      path.dirname(fileParseWorker),
      path.basename(HEADLESS_EDITOR_WORKER_RELATIVE_PATH),
    );
  }

  return path.join(/* turbopackIgnore: true */ process.cwd(), HEADLESS_EDITOR_WORKER_RELATIVE_PATH);
};
