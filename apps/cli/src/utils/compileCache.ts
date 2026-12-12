import os from 'node:os';
import path from 'node:path';

import { resolveCliDirName } from '../constants/identity';

/**
 * V8 code cache for the CLI bundle, `~/.lobehub/compile-cache` (or the
 * `LOBEHUB_CLI_HOME` override).
 *
 * A dispatched agent run starts a fresh `lh hetero exec` process, and about
 * 140 ms of its ~230 ms start-up is V8 compiling the 15 MB single-file
 * bundle. Node only reads `NODE_COMPILE_CACHE` at process start (calling
 * `module.enableCompileCache()` from inside the bundle is too late: the main
 * module is already compiled), so the spawner sets it. The cache is keyed by
 * the file's content and the Node/V8 version, so an upgrade never reads a
 * stale one.
 */
export const resolveCompileCacheDir = (): string =>
  path.join(os.homedir(), resolveCliDirName(), 'compile-cache');

/**
 * Stop a wrapper that was handed {@link resolveCompileCacheDir} from passing
 * it on: the agent it spawns, and every Node program that agent runs, would
 * otherwise fill the cache with unrelated code. A cache directory the user
 * chose themselves is left alone.
 */
export const dropOwnCompileCacheEnv = (env: NodeJS.ProcessEnv = process.env): void => {
  if (env.NODE_COMPILE_CACHE === resolveCompileCacheDir()) delete env.NODE_COMPILE_CACHE;
};
