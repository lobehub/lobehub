import type * as ChildProcess from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { home, npmRoot } = vi.hoisted(() => ({ home: { dir: '' }, npmRoot: { dir: '' } }));

// The CLI the desktop app runs finds no sharp next to itself, only in the global packages.
vi.mock('./sharpModule', () => ({
  importLocalSharp: vi.fn(async () => {
    throw Object.assign(new Error("Cannot find package 'sharp'"), { code: 'ERR_MODULE_NOT_FOUND' });
  }),
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  execFileSync: vi.fn(() => npmRoot.dir),
}));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof os>();
  const mocked = { ...actual, homedir: () => home.dir };
  return { ...mocked, default: mocked };
});

/** A global `sharp` package whose entry runs `body`. */
const installSharp = async (body: string) => {
  const dir = path.join(npmRoot.dir, 'sharp');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'package.json'), '{"name":"sharp","main":"index.js"}');
  await writeFile(path.join(dir, 'index.js'), body);
};

const freshFit = async () => {
  vi.resetModules();
  return import('./fit');
};

describe('loadSharp from the global packages', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'lh-sharp-'));
    // Like `npm root -g`, a folder named node_modules.
    npmRoot.dir = path.join(dir, 'npm', 'node_modules');
    home.dir = path.join(dir, 'home');
    await mkdir(npmRoot.dir, { recursive: true });
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  it('asks for sharp and its WebAssembly build when there is none', async () => {
    const fit = await freshFit();

    expect(await fit.loadSharp()).toBeUndefined();
    expect(fit.sharpUnavailableHint()).toBe(fit.SHARP_INSTALL_HINT);
    expect(fit.SHARP_INSTALL_HINT).toContain('npm install -g sharp @img/sharp-wasm32');
  });

  it('says sharp is there but will not load when its native binary is refused', async () => {
    // What the desktop app's signed runtime does to a sharp binary another team signed.
    await installSharp(
      'throw new Error(\'Could not load the "sharp" module using the darwin-arm64 runtime\');',
    );
    const fit = await freshFit();

    expect(await fit.loadSharp()).toBeUndefined();
    const hint = fit.sharpUnavailableHint();
    expect(hint).toBe(fit.sharpUnloadableHint(npmRoot.dir));
    expect(hint).toContain('does not load here');
    expect(hint).toContain('@img/sharp-wasm32');
    await expect(fit.requireSharp()).rejects.toThrow(hint);
  });

  it('loads a working global sharp', async () => {
    await installSharp('module.exports = function sharp() {};');
    const fit = await freshFit();

    const sharp = await fit.loadSharp();
    expect(sharp).toBeTypeOf('function');
    expect(sharp?.name).toBe('sharp');
  });
});
