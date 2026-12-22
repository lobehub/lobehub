import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import type * as Kernel from '@betteroffice/pptx';
import type { DeckSnapshot, PresentationHandle } from '@betteroffice/pptx';

/** The server build copies the kernel's binary here; see `viteHonoBuild.config.ts`. */
export const SLIDES_WASM_FILE = 'pptx_wasm_bg.wasm';

/**
 * In the build, `import.meta.dirname` is `dist` or `dist/chunks` and the binary
 * sits in `dist`. Anywhere else (dev server, tests) it is in the package.
 */
const locateWasm = () => {
  const bundled = [
    path.join(import.meta.dirname, SLIDES_WASM_FILE),
    path.join(import.meta.dirname, '..', SLIDES_WASM_FILE),
  ].find((file) => existsSync(file));
  if (bundled) return bundled;

  const entry = createRequire(import.meta.url).resolve('@betteroffice/pptx');
  return path.join(path.dirname(entry), 'generated', SLIDES_WASM_FILE);
};

let kernel: Promise<typeof Kernel> | undefined;

/** Loaded on the first deck, not at server start: the binary is 7 MB. */
const loadKernel = () => {
  kernel ??= (async () => {
    const module = await import('@betteroffice/pptx');
    await module.initWasm(await readFile(locateWasm()));
    return module;
  })().catch((error) => {
    kernel = undefined;
    throw error;
  });
  return kernel;
};

/** Run with an open deck and free its memory afterwards. */
export const withDeck = async <T>(
  bytes: Uint8Array,
  run: (handle: PresentationHandle) => T,
): Promise<T> => {
  const { openPresentation } = await loadKernel();
  const handle = openPresentation(bytes);
  try {
    return run(handle);
  } finally {
    handle.dispose();
  }
};

export type { DeckSnapshot, PresentationHandle };
