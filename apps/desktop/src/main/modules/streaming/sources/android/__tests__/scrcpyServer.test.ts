import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ensureScrcpyServer } from '../scrcpyServer';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'scrcpy-server-'));
});

afterEach(async () => {
  await rm(dir, { force: true, recursive: true });
});

describe('ensureScrcpyServer', () => {
  it('refuses a download that does not match the pinned digest and keeps nothing', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    await expect(ensureScrcpyServer(dir, fetchImpl as unknown as typeof fetch)).rejects.toThrow(
      /checksum/,
    );
    await expect(readFile(path.join(dir, 'scrcpy-server-v5.1'))).rejects.toThrow();
  });

  it('downloads again over a cached file that was tampered with', async () => {
    await writeFile(path.join(dir, 'scrcpy-server-v5.1'), 'not the jar');
    const fetchImpl = vi.fn(async () => new Response('still not the jar'));
    await expect(ensureScrcpyServer(dir, fetchImpl as unknown as typeof fetch)).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('reports a failed download with its status', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 404 }));
    await expect(ensureScrcpyServer(dir, fetchImpl as unknown as typeof fetch)).rejects.toThrow(
      /HTTP 404/,
    );
  });
});
