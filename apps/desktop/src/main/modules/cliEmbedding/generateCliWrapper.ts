import { existsSync } from 'node:fs';
import { chmod, mkdir, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import { app } from 'electron';

import { createLogger } from '@/utils/logger';

import { CLI_ENTRY_FILE, writeCliEntry } from './cliEntry';

const logger = createLogger('modules:cliEmbedding');

/**
 * Resolve the correct Electron binary path per platform.
 * - AppImage: use APPIMAGE env var (the actual .AppImage file)
 * - Others: app.getPath('exe')
 */
function resolveElectronBinary(): string {
  if (process.platform === 'linux' && process.env.APPIMAGE) {
    return process.env.APPIMAGE;
  }
  return app.getPath('exe');
}

/**
 * The CLI bundled with the running core, inside packaged resources. It is the fallback
 * whenever no newer CLI was installed over the air.
 */
export function resolveBuiltinCliScript(): string {
  if (app.isPackaged) {
    return path.join(
      (globalThis.__SHELL__?.coreDir ?? path.join(process.resourcesPath, 'core.asar')).replace(
        /\.asar$/,
        '.asar.unpacked',
      ),
      'cli',
      'dist',
      'index.js',
    );
  }
  // Dev mode: app.getAppPath() points to apps/desktop/, go up to apps/cli/
  return path.join(app.getAppPath(), '..', 'cli', 'dist', 'index.js');
}

/** Root of the cli OTA component: pointer.json, versions/, and the generated entry. */
export function getCliOtaRoot(): string {
  return path.join(app.getPath('userData'), 'ota', 'cli');
}

/**
 * (Re)write the entry every embedded CLI call runs. Synchronous and cheap, so it runs at
 * startup before anything spawns the CLI, keeping the builtin fallback path current.
 */
export function prepareCliEntry(): string {
  return writeCliEntry(getCliOtaRoot(), resolveBuiltinCliScript());
}

/**
 * Script to run for an embedded CLI call: the generated entry, which picks the CLI version
 * installed over the air and falls back to the bundled one; the bundled CLI itself before
 * the entry exists.
 */
export function resolveCliScript(): string {
  const entry = path.join(getCliOtaRoot(), CLI_ENTRY_FILE);
  return existsSync(entry) ? entry : resolveBuiltinCliScript();
}

/**
 * The `@lydell/node-pty` this app ships (inside `app.asar`, native parts
 * unpacked). The embedded CLI sits outside that tree and cannot resolve it on
 * its own, so a PTY session would fail without this path.
 */
export const resolveAppPtyModule = (): string | undefined => {
  try {
    return createRequire(path.join(app.getAppPath(), 'package.json')).resolve('@lydell/node-pty');
  } catch (error) {
    logger.warn(
      `node-pty not resolvable, the embedded CLI runs without a PTY: ${(error as Error).message}`,
    );
    return undefined;
  }
};

/**
 * Env var the CLI reads to load node-pty from {@link resolveAppPtyModule}:
 * `lh term` starts its host from the wrapper, outside any app-spawned process
 * that could hand the path over.
 */
export const NODE_PTY_PATH_ENV = 'LOBEHUB_NODE_PTY_PATH';

/**
 * Get the user-writable bin directory for CLI wrapper.
 */
export function getCliWrapperDir(): string {
  return path.join(app.getPath('userData'), 'bin');
}

/**
 * Generate shell wrapper scripts that invoke the embedded CLI
 * using Electron's Node.js runtime via ELECTRON_RUN_AS_NODE=1.
 *
 * The wrapper always runs the generated entry, which resolves the CLI version per call, so
 * an over-the-air CLI update never rewrites it. Called on every app launch to keep the
 * Electron binary path up to date after app updates.
 */
export async function generateCliWrapper(): Promise<void> {
  const electronBin = resolveElectronBinary();
  const cliScript = prepareCliEntry();
  const wrapperDir = getCliWrapperDir();
  const ptyModule = resolveAppPtyModule();

  await mkdir(wrapperDir, { recursive: true });

  if (process.platform === 'win32') {
    const content = [
      '@echo off',
      'set ELECTRON_RUN_AS_NODE=1',
      ...(ptyModule ? [`set "${NODE_PTY_PATH_ENV}=${ptyModule}"`] : []),
      `"${electronBin}" "${cliScript}" %*`,
    ].join('\r\n');

    const cmdPath = path.join(wrapperDir, 'lobehub.cmd');
    await atomicWrite(cmdPath, content);

    // Create short aliases: lh.cmd, lobe.cmd (copies on Windows, symlinks unreliable)
    for (const alias of ['lh.cmd', 'lobe.cmd']) {
      await atomicWrite(path.join(wrapperDir, alias), content);
    }

    logger.info(`CLI wrapper generated: ${cmdPath}`);
  } else {
    const content = [
      '#!/bin/sh',
      ...(ptyModule
        ? [
            `${NODE_PTY_PATH_ENV}='${ptyModule.replaceAll("'", `'\\''`)}'`,
            `export ${NODE_PTY_PATH_ENV}`,
          ]
        : []),
      `ELECTRON_RUN_AS_NODE=1 exec "${electronBin}" "${cliScript}" "$@"`,
    ].join('\n');

    const wrapperPath = path.join(wrapperDir, 'lobehub');
    await atomicWrite(wrapperPath, content);
    await chmod(wrapperPath, 0o755);

    // Create short aliases: lh, lobe → lobehub
    for (const alias of ['lh', 'lobe']) {
      const linkPath = path.join(wrapperDir, alias);
      await unlink(linkPath).catch(() => {});
      await symlink('lobehub', linkPath);
    }

    logger.info(`CLI wrapper generated: ${wrapperPath}`);
  }
}

/**
 * Atomic write: write to temp file then rename to avoid partial reads.
 */
async function atomicWrite(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  await writeFile(tmpPath, content, 'utf8');
  await rename(tmpPath, filePath);
}
