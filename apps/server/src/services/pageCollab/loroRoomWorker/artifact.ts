import path from 'node:path';

/** Explicit path of the built worker (`loroRoomWorker.mjs`). */
export const LORO_ROOM_WORKER_PATH_ENV = 'LORO_ROOM_WORKER_PATH';

/**
 * Where `build:file-parse-worker` writes the Loro room worker, relative to the app root: next
 * to the file-parse worker, so it travels with it.
 */
const LORO_ROOM_WORKER_RELATIVE_PATH = 'dist/file-parse-worker/loroRoomWorker.mjs';

/**
 * Kept in its own module, like the headless editor worker's `artifact.ts`: the thread is started
 * by absolute path, and a path the bundler can partly evaluate at the `new Worker()` call site
 * would make it trace the whole project as the worker's sources.
 *
 * Resolution order: `LORO_ROOM_WORKER_PATH`, then next to `FILE_PARSE_WORKER_PATH`, then the
 * default location under the working directory. Under Vitest only the explicit path counts.
 */
export const resolveLoroRoomWorkerPath = (): string | undefined => {
  const explicit = process.env[LORO_ROOM_WORKER_PATH_ENV];
  if (explicit) return explicit;
  if (process.env.VITEST) return undefined;

  const fileParseWorker = process.env.FILE_PARSE_WORKER_PATH;
  if (fileParseWorker) {
    return path.join(path.dirname(fileParseWorker), path.basename(LORO_ROOM_WORKER_RELATIVE_PATH));
  }

  return path.join(/* turbopackIgnore: true */ process.cwd(), LORO_ROOM_WORKER_RELATIVE_PATH);
};
