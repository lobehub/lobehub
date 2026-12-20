import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  downloadScrcpyServer,
  ensureScrcpyServer,
  SCRCPY_SERVER_FILE,
  stageScrcpyServer,
} from '../scrcpyServer';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'scrcpy-server-'));
});

afterEach(async () => {
  await rm(dir, { force: true, recursive: true });
});

const asFetch = (impl: (...args: any[]) => Promise<Response>) => impl as unknown as typeof fetch;

describe('ensureScrcpyServer', () => {
  it('does not trust a wrong file next to the bundle and falls back to the download', async () => {
    const bundledDir = path.join(dir, 'bundle');
    await mkdir(bundledDir);
    await writeFile(path.join(bundledDir, SCRCPY_SERVER_FILE), 'not the jar');
    const fetchImpl = vi.fn(async () => new Response('', { status: 500 }));
    await expect(
      ensureScrcpyServer({ bundledDir, cacheDir: dir }, asFetch(fetchImpl)),
    ).rejects.toThrow(/HTTP 500/);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('refuses a download that does not match the pinned digest and keeps nothing', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    await expect(ensureScrcpyServer({ cacheDir: dir }, asFetch(fetchImpl))).rejects.toThrow(
      /checksum/,
    );
    await expect(readFile(path.join(dir, SCRCPY_SERVER_FILE))).rejects.toThrow();
  });

  it('downloads again over a cached file that was tampered with', async () => {
    await writeFile(path.join(dir, SCRCPY_SERVER_FILE), 'not the jar');
    const fetchImpl = vi.fn(async () => new Response('still not the jar'));
    await expect(ensureScrcpyServer({ cacheDir: dir }, asFetch(fetchImpl))).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('reports a failed download with its status', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 404 }));
    await expect(ensureScrcpyServer({ cacheDir: dir }, asFetch(fetchImpl))).rejects.toThrow(
      /HTTP 404/,
    );
  });
});

describe('downloadScrcpyServer', () => {
  it('gives up on a download that stalls instead of hanging', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    await expect(
      downloadScrcpyServer(path.join(dir, SCRCPY_SERVER_FILE), asFetch(fetchImpl), 20),
    ).rejects.toThrow();
  });
});

describe('stageScrcpyServer', () => {
  it('copies the committed jar into the host output, matching the pinned digest', async () => {
    const outDir = path.join(dir, 'out');
    const target = await stageScrcpyServer(
      path.resolve(__dirname, '../../../../../../../vendor/scrcpy'),
      outDir,
    );
    expect(target).toBe(path.join(outDir, SCRCPY_SERVER_FILE));
    // The host trusts the staged copy without a download, and hands adb a plain file outside the
    // bundle (which may be inside an asar archive).
    const fetchImpl = vi.fn();
    const cacheDir = path.join(dir, 'cache');
    const pushed = await ensureScrcpyServer({ bundledDir: outDir, cacheDir }, asFetch(fetchImpl));
    expect(pushed).toBe(path.join(cacheDir, SCRCPY_SERVER_FILE));
    expect(await readFile(pushed)).toEqual(await readFile(target));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fails the build when the committed jar does not match', async () => {
    const vendorDir = path.join(dir, 'vendor');
    await mkdir(vendorDir);
    await writeFile(path.join(vendorDir, SCRCPY_SERVER_FILE), 'not the jar');
    await expect(stageScrcpyServer(vendorDir, path.join(dir, 'out'))).rejects.toThrow(
      /does not match/,
    );
  });
});
