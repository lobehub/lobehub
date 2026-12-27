import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  downloadScrcpyServer,
  ensureScrcpyServer,
  SCRCPY_SERVER_FILE,
  SCRCPY_SERVER_URLS,
  stageScrcpyServer,
} from '../scrcpyServer';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'scrcpy-server-'));
});

afterEach(async () => {
  await rm(dir, { force: true, recursive: true });
});

const JAR = Buffer.from('a stand-in for the jar');
const sha256 = createHash('sha256').update(JAR).digest('hex');
const urls = ['https://mirror.example/jar', 'https://github.example/jar'];

/** A fetch answering each URL with the given body, status or a stall (`'hang'`). */
const fakeFetch = (answers: Record<string, Buffer | number | 'hang'>) =>
  vi.fn(async (url: string, init?: RequestInit) => {
    const answer = answers[url];
    if (answer === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
      });
    }
    if (typeof answer === 'number') return new Response('', { status: answer });
    return new Response(new Uint8Array(answer));
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

describe('downloadScrcpyServer', () => {
  it('tries our CDN before GitHub', () => {
    expect(new URL(SCRCPY_SERVER_URLS[0]).host).toBe('chat-cloud.lobeobjects.space');
    expect(new URL(SCRCPY_SERVER_URLS.at(-1)!).host).toBe('github.com');
  });

  it('takes the first source that answers with the right bytes', async () => {
    const fetchImpl = fakeFetch({ [urls[0]]: JAR, [urls[1]]: JAR });
    const target = path.join(dir, SCRCPY_SERVER_FILE);
    await downloadScrcpyServer(target, { fetchImpl, sha256, urls });
    expect(await readFile(target)).toEqual(JAR);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('moves on from a stalled or wrong source, and names each when all fail', async () => {
    const stalled = fakeFetch({ [urls[0]]: 'hang', [urls[1]]: JAR });
    const target = path.join(dir, SCRCPY_SERVER_FILE);
    await downloadScrcpyServer(target, { fetchImpl: stalled, sha256, timeoutMs: 20, urls });
    expect(await readFile(target)).toEqual(JAR);

    const broken = fakeFetch({ [urls[0]]: Buffer.from('tampered'), [urls[1]]: 404 });
    await expect(
      downloadScrcpyServer(path.join(dir, 'other'), { fetchImpl: broken, sha256, urls }),
    ).rejects.toThrow(/mirror\.example: checksum mismatch; github\.example: HTTP 404/);
    await expect(readFile(path.join(dir, 'other'))).rejects.toThrow();
  });
});

describe('ensureScrcpyServer', () => {
  it('hands adb a plain copy of the bundled jar, without any download', async () => {
    const bundledDir = path.join(dir, 'bundle');
    await mkdir(bundledDir);
    await writeFile(path.join(bundledDir, SCRCPY_SERVER_FILE), JAR);
    const fetchImpl = fakeFetch({});
    const cacheDir = path.join(dir, 'cache');
    const pushed = await ensureScrcpyServer({ bundledDir, cacheDir }, { fetchImpl, sha256 });
    expect(pushed).toBe(path.join(cacheDir, SCRCPY_SERVER_FILE));
    expect(await readFile(pushed)).toEqual(JAR);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not trust a wrong bundled file and downloads instead', async () => {
    const bundledDir = path.join(dir, 'bundle');
    await mkdir(bundledDir);
    await writeFile(path.join(bundledDir, SCRCPY_SERVER_FILE), 'not the jar');
    const fetchImpl = fakeFetch({ [urls[0]]: JAR });
    const pushed = await ensureScrcpyServer(
      { bundledDir, cacheDir: dir },
      { fetchImpl, sha256, urls },
    );
    expect(await readFile(pushed)).toEqual(JAR);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});

describe('stageScrcpyServer', () => {
  it('downloads once into the build cache and reuses it', async () => {
    const fetchImpl = fakeFetch({ [urls[0]]: JAR });
    const cacheDir = path.join(dir, 'cache');
    const first = await stageScrcpyServer(path.join(dir, 'out1'), cacheDir, {
      fetchImpl,
      sha256,
      urls,
    });
    await stageScrcpyServer(path.join(dir, 'out2'), cacheDir, { fetchImpl, sha256, urls });
    expect(await readFile(first)).toEqual(JAR);
    expect(await readFile(path.join(dir, 'out2', SCRCPY_SERVER_FILE))).toEqual(JAR);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('fails when no source has the jar, so a release build cannot ship without it', async () => {
    const fetchImpl = fakeFetch({ [urls[0]]: 500, [urls[1]]: 500 });
    await expect(
      stageScrcpyServer(path.join(dir, 'out'), dir, { fetchImpl, sha256, urls }),
    ).rejects.toThrow(/Could not download/);
  });
});
