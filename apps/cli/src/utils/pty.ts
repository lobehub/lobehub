import { createRequire } from 'node:module';

import type * as NodePty from '@lydell/node-pty';

/**
 * `@lydell/node-pty` is a native module: it ships a prebuilt binary per
 * platform and cannot be bundled, so it stays a real runtime dependency and is
 * marked external in `tsdown.config.ts`. It is also imported lazily, because
 * the CLI bundle is embedded in contexts that have no `node_modules` at all
 * (the desktop app runs it from `Resources/bin`) — a static import would make
 * every one of those fail at startup, while a host that never opens a terminal
 * never resolves this at all.
 */
let ptyModulePath: string | undefined;

/**
 * Load `@lydell/node-pty` from this file instead of resolving it next to the
 * CLI bundle. The desktop app runs the CLI from `core.asar.unpacked/cli`, which
 * has no `node_modules`; it passes the copy it ships itself.
 */
export const setPtyModulePath = (modulePath: string | undefined) => {
  ptyModulePath = modulePath;
  ptyModule = undefined;
};

const importPty = (): Promise<typeof NodePty> =>
  ptyModulePath
    ? Promise.resolve(createRequire(import.meta.url)(ptyModulePath))
    : import('@lydell/node-pty');
let ptyModule: ReturnType<typeof importPty> | undefined;

export const loadPty = () => {
  ptyModule ??= importPty();
  // A failed load stays retryable instead of caching the rejection forever.
  ptyModule.catch(() => {
    ptyModule = undefined;
  });
  return ptyModule;
};
