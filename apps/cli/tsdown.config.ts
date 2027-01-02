import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'tsdown';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(repoRoot, 'packages/file-loaders/package.json'));
const pdfjsCMapsDir = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'cmaps');

export default defineConfig({
  banner: { js: '#!/usr/bin/env node' },
  clean: true,
  // PDF.js reads predefined CJK character maps from a directory at runtime.
  // The CLI bundle has no node_modules, so ship them beside the bundle.
  copy: [{ from: pdfjsCMapsDir, to: 'dist' }],
  deps: {
    // The desktop app executes this bundle directly from Resources/bin, where
    // the published package's node_modules tree does not exist. Keep the only
    // production dependency inside the bundle so the embedded CLI is truly
    // self-contained instead of failing at startup with ERR_MODULE_NOT_FOUND.
    alwaysBundle: ['ws'],
    // `@lydell/node-pty` is deliberately NOT bundled: it loads a prebuilt
    // native binary per platform, which bundling would break. It stays a real
    // runtime dependency and is imported lazily (see `src/device/terminal.ts`),
    // so only a process that actually opens a remote terminal resolves it —
    // the desktop-embedded CLI keeps working without it.
    // `sharp` likewise loads a native binary: it is an optional dependency, and `lh emoji`
    // imports it lazily and says how to install it when it is missing (see `commands/emoji/fit.ts`).
    neverBundle: ['@lydell/node-pty', 'sharp'],
  },
  entry: ['src/index.ts'],
  fixedExtension: false,
  format: ['esm'],
  inputOptions(options) {
    // Rolldown downgrades an unresolvable import to an external dependency and
    // still reports a successful build, so a workspace package that fails to
    // resolve (a broken `node_modules` link, a renamed package) silently ships
    // a bundle that dies at startup with ERR_MODULE_NOT_FOUND. Nothing the CLI
    // imports is expected to be external, so treat it as a build failure.
    options.onLog = (level, log, defaultHandler) => {
      if (log.code === 'UNRESOLVED_IMPORT') {
        throw new Error(
          `Unresolved import in the CLI bundle: ${log.message}. The embedded CLI has no node_modules at runtime, so every import must be bundled.`,
        );
      }

      defaultHandler(level, log);
    };

    return options;
  },
  minify: !!process.env.MINIFY,
  outputOptions: {
    codeSplitting: false,
  },
  platform: 'node',
  // Bundled CommonJS modules such as write-file-atomic use __filename.
  shims: true,
  // Matches the `engines.node` floor: reading a compressed trace snapshot needs
  // `node:zlib` zstd, which lands in 22.15. Node 20 went EOL in April 2026.
  target: 'node22',
});
