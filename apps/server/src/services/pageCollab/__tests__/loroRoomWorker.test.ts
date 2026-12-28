// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createHeadlessEditor } from '@lobehub/editor/headless';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildFileParseWorker } from '../../../../../../scripts/buildFileParseWorker.mjs';

// The real build artifact in real threads: what a deployment runs.
const BUILD_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 120_000;
// A cold thread on a loaded CI runner can take longer than the deployment deadline; these
// tests check which thread runs each job, not how long it takes.
const JOB_TIMEOUT_MS = 30_000;
const WORKER_PATH_ENV = 'LORO_ROOM_WORKER_PATH';

const editorDataOf = (markdown: string) => {
  const editor = createHeadlessEditor();
  editor.hydrateMarkdown(markdown, { keepId: true });
  const { editorData } = editor.export();
  editor.destroy();
  return editorData as any;
};

/** A page of about `chars` characters of headings, prose and lists. */
const longPage = (chars: number) => {
  let page = '# Plan\n\n';
  for (let i = 0; page.length < chars; i++) {
    page += `## Section ${i}\n\nSome text with **bold** and a [link](https://example.com/${i}).\n\n- item ${i}\n\n`;
  }
  return page;
};

let dir: string;
let workerPath: string;
const previousPath = process.env[WORKER_PATH_ENV];

/** A fresh copy of the module graph, so the runner reads the environment set by the test. */
const loadRunner = async (workerPathEnv?: string) => {
  vi.resetModules();
  if (workerPathEnv === undefined) delete process.env[WORKER_PATH_ENV];
  else process.env[WORKER_PATH_ENV] = workerPathEnv;
  return import('../loroRoomWorker');
};

let loaded: Awaited<ReturnType<typeof loadRunner>> | undefined;

/** Resolves once every thread of the runner has exited. */
const allThreadsGone = async () => {
  for (let i = 0; i < 200; i++) {
    if ((loaded?.getLoroRoomWorkerPool()?.stats().workers ?? 0) === 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
};

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'loro-room-worker-'));
  const fileParseWorkerPath = await buildFileParseWorker({ outdir: path.join(dir, 'artifact') });
  workerPath = path.join(path.dirname(fileParseWorkerPath), 'loroRoomWorker.mjs');
}, BUILD_TIMEOUT_MS);

afterEach(async () => {
  await loaded?.getLoroRoomWorkerPool()?.close();
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('lobehub.loroRoomWorker.sharedPool')];
  loaded = undefined;
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (previousPath === undefined) delete process.env[WORKER_PATH_ENV];
  else process.env[WORKER_PATH_ENV] = previousPath;
  await rm(dir, { force: true, recursive: true });
});

describe('Loro room jobs on disposable worker threads', () => {
  it(
    'builds every seed on a fresh thread that exits after it, so its wasm memory goes with it',
    async () => {
      loaded = await loadRunner(workerPath);
      const editorData = editorDataOf(longPage(200_000));

      const seeds = [];
      for (let i = 0; i < 4; i++) {
        seeds.push(
          await loaded.runLoroRoomJob(
            { editorData, kind: 'loroSeed', title: `Plan ${i}` },
            { timeoutMs: JOB_TIMEOUT_MS },
          ),
        );
      }

      const threadIds = seeds.map((seed) => seed.threadId);
      // Never the request thread (0), and never the same thread twice.
      expect(threadIds.every((id) => id > 0)).toBe(true);
      expect(new Set(threadIds).size).toBe(threadIds.length);
      expect(await allThreadsGone()).toBe(true);

      const projected = await loaded.runLoroRoomJob(
        { kind: 'loroProject', state: seeds[3].update },
        { timeoutMs: JOB_TIMEOUT_MS },
      );
      expect(projected.threadId).toBeGreaterThan(0);
      expect(projected.threadId).not.toBe(threadIds[3]);
      expect(projected.markdown).toContain('## Section 0');
      expect(projected.title).toBe('Plan 3');
      expect(projected.lostBlocks).toBe(false);
      expect(await allThreadsGone()).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'runs concurrent jobs on separate threads and answers each with its own result',
    async () => {
      loaded = await loadRunner(workerPath);

      // Short pages run on the request thread; sized as long ones, they take the threads.
      const long = {
        bodyBytes: loaded.LORO_ROOM_IN_PROCESS_MAX_BODY_BYTES,
        timeoutMs: JOB_TIMEOUT_MS,
      };
      const results = await Promise.all(
        ['one', 'two', 'three'].map((word) =>
          loaded!.runLoroRoomJob(
            {
              editorData: editorDataOf(`# ${word}\n\nbody ${word}\n`),
              kind: 'loroSeed',
              title: word,
            },
            long,
          ),
        ),
      );
      const projections = await Promise.all(
        results.map((seed) =>
          loaded!.runLoroRoomJob({ kind: 'loroProject', state: seed.update }, long),
        ),
      );

      expect(results.every((seed) => seed.threadId > 0)).toBe(true);

      expect(projections.map((projection) => projection.title)).toEqual(['one', 'two', 'three']);
      expect(projections.map((projection) => projection.markdown)).toEqual([
        '# one\n\nbody one\n',
        '# two\n\nbody two\n',
        '# three\n\nbody three\n',
      ]);
      expect(await allThreadsGone()).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it('runs on the request thread when the worker artifact is missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    loaded = await loadRunner(path.join(dir, 'missing/loroRoomWorker.mjs'));

    const seed = await loaded.runLoroRoomJob({
      editorData: editorDataOf('# Inline\n\nbody\n'),
      kind: 'loroSeed',
      title: 'Inline',
    });

    expect(seed.threadId).toBe(0);
    expect(loaded.getLoroRoomWorkerPool()).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Worker not found'));
    const projected = await loaded.runLoroRoomJob({ kind: 'loroProject', state: seed.update });
    expect(projected.markdown).toBe('# Inline\n\nbody\n');
  });
});
