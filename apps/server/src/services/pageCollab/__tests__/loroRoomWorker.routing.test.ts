// @vitest-environment node
import type * as NodeFs from 'node:fs';

import { createHeadlessEditor } from '@lobehub/editor/headless';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HeadlessEditorUnavailableError } from '@/server/services/headlessEditorWorker/protocol';

const { pool } = vi.hoisted(() => ({
  pool: { close: vi.fn(), run: vi.fn(), stats: vi.fn(() => ({ busy: 0, queued: 0, workers: 0 })) },
}));

vi.mock('@/server/services/headlessEditorWorker/pool', () => ({
  createHeadlessEditorPool: vi.fn(() => pool),
}));
vi.mock('../loroRoomWorker/artifact', () => ({
  LORO_ROOM_WORKER_PATH_ENV: 'LORO_ROOM_WORKER_PATH',
  resolveLoroRoomWorkerPath: () => '/virtual/loroRoomWorker.mjs',
}));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>();
  return {
    ...fs,
    existsSync: (file: string) => file === '/virtual/loroRoomWorker.mjs' || fs.existsSync(file),
  };
});

const { runLoroRoomJob } = await import('../loroRoomWorker');

const MiB = 1024 * 1024;

const editorDataOf = (markdown: string) => {
  const editor = createHeadlessEditor();
  editor.hydrateMarkdown(markdown, { keepId: true });
  const { editorData } = editor.export();
  editor.destroy();
  return editorData as any;
};

const smallPage = editorDataOf('# Small\n\nbody\n');

describe('runLoroRoomJob routing by size', () => {
  beforeEach(() => {
    pool.run.mockReset();
    pool.run.mockResolvedValue({ threadId: 7, update: new Uint8Array([1]) });
  });

  // Starting a thread costs about as much as the job on a short page.
  it('seeds a page under 1 MiB on the request thread', async () => {
    const seed = await runLoroRoomJob({ editorData: smallPage, kind: 'loroSeed', title: 'Small' });

    expect(seed.threadId).toBe(0);
    expect(pool.run).not.toHaveBeenCalled();
  });

  it('projects a room of a page under 1 MiB on the request thread', async () => {
    const seed = await runLoroRoomJob({ editorData: smallPage, kind: 'loroSeed', title: 'Small' });

    const projected = await runLoroRoomJob({ kind: 'loroProject', state: seed.update });

    expect(projected.threadId).toBe(0);
    expect(projected.markdown).toBe('# Small\n\nbody\n');
    expect(pool.run).not.toHaveBeenCalled();
  });

  // Within the room's own 10 s seed wait, so a slow seed fails here first.
  it('seeds a page of 1 MiB or more on a worker within 9 s', async () => {
    await runLoroRoomJob(
      { editorData: smallPage, kind: 'loroSeed', title: 'Long' },
      { bodyBytes: MiB },
    );

    expect(pool.run).toHaveBeenCalledWith(expect.objectContaining({ kind: 'loroSeed' }), {
      timeoutMs: 9000,
    });
  });

  it("uses a caller's deadline in place of the job's own", async () => {
    await runLoroRoomJob(
      { editorData: smallPage, kind: 'loroSeed', title: 'Long' },
      { bodyBytes: MiB, timeoutMs: 30_000 },
    );

    expect(pool.run).toHaveBeenCalledWith(expect.objectContaining({ kind: 'loroSeed' }), {
      timeoutMs: 30_000,
    });
  });

  it('projects the room of a long page on a worker within 25 s', async () => {
    pool.run.mockResolvedValue({ markdown: '', threadId: 7 });

    await runLoroRoomJob({ kind: 'loroProject', state: new Uint8Array(Math.ceil(0.62 * MiB)) });

    expect(pool.run).toHaveBeenCalledWith(expect.objectContaining({ kind: 'loroProject' }), {
      timeoutMs: 25_000,
    });
  });

  // A burst of long pages must not fail the seeds past the queue with a 500.
  it('runs a job on the request thread when the worker queue is full', async () => {
    pool.run.mockRejectedValue(new HeadlessEditorUnavailableError('queue_full', 'busy'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const seed = await runLoroRoomJob(
      { editorData: smallPage, kind: 'loroSeed', title: 'Long' },
      { bodyBytes: 2 * MiB },
    );

    expect(pool.run).toHaveBeenCalled();
    expect(seed.threadId).toBe(0);
    expect(seed.update.byteLength).toBeGreaterThan(0);
    warn.mockRestore();
  });

  it('still fails a job that ran past its deadline on the worker', async () => {
    pool.run.mockRejectedValue(new HeadlessEditorUnavailableError('timeout', 'slow'));

    await expect(
      runLoroRoomJob(
        { editorData: smallPage, kind: 'loroSeed', title: 'Long' },
        { bodyBytes: 2 * MiB },
      ),
    ).rejects.toMatchObject({ reason: 'timeout' });
  });
});
