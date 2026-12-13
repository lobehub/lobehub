// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildFileParseWorker } from '../../../../../scripts/buildFileParseWorker.mjs';
import { HEADLESS_EDITOR_WORKER_PATH_ENV } from '../headlessEditorWorker/artifact';
import { HeadlessEditorUnavailableError } from '../headlessEditorWorker/protocol';

// The public snapshot API against the real worker artifact: what a deployment runs.
const BUILD_TIMEOUT_MS = 120_000;
const LARGE_DOCUMENT_TEST_TIMEOUT_MS = 60_000;

/** A docs-style page of about `chars` characters: headings, prose, lists, tables and code. */
const docsPage = (chars: number) => {
  let page = '# Docs\n\n';
  for (let i = 0; page.length < chars; i++) {
    page += `## Section ${i}\n\nSome text with **bold**, _italic_, \`code\` and a [link](https://example.com/${i}). Lorem ipsum dolor sit amet, consectetur adipiscing elit.\n\n- item ${i}\n  - nested\n\n| a | b |\n| - | - |\n| ${i} | v |\n\n\`\`\`ts\nconst x${i} = ${i};\n\`\`\`\n\n`;
  }
  return page;
};

/**
 * Timer ticks this thread serves while `run` is in flight. A conversion on the request thread is
 * one synchronous block, so no timer fires until it has finished.
 */
const ticksDuring = async <T>(run: () => Promise<T>) => {
  let ticks = 0;
  const ticker = setInterval(() => (ticks += 1), 5);
  try {
    const value = await run();
    return { ticks, value };
  } finally {
    clearInterval(ticker);
  }
};

let dir: string;
let workerPath: string;
const previousEnv = {
  path: process.env[HEADLESS_EDITOR_WORKER_PATH_ENV],
  timeout: process.env.HEADLESS_EDITOR_TIMEOUT,
};

/** A fresh copy of the module graph, so the pool reads the environment set by the test. */
const loadHeadlessEditor = async (env: { path?: string; timeoutMs?: number }) => {
  vi.resetModules();
  if (env.path === undefined) delete process.env[HEADLESS_EDITOR_WORKER_PATH_ENV];
  else process.env[HEADLESS_EDITOR_WORKER_PATH_ENV] = env.path;
  if (env.timeoutMs === undefined) delete process.env.HEADLESS_EDITOR_TIMEOUT;
  else process.env.HEADLESS_EDITOR_TIMEOUT = String(env.timeoutMs);

  const [editor, worker] = await Promise.all([
    import('./headlessEditor'),
    import('../headlessEditorWorker'),
  ]);
  return { ...editor, ...worker };
};

let loaded: Awaited<ReturnType<typeof loadHeadlessEditor>> | undefined;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'headless-editor-api-'));
  const fileParseWorkerPath = await buildFileParseWorker({ outdir: path.join(dir, 'artifact') });
  workerPath = path.join(path.dirname(fileParseWorkerPath), 'headlessEditorWorker.mjs');
}, BUILD_TIMEOUT_MS);

const SHARED_POOL_KEY = Symbol.for('lobehub.headlessEditor.sharedPool');

afterEach(async () => {
  await loaded?.getHeadlessEditorPool()?.close();
  delete (globalThis as Record<symbol, unknown>)[SHARED_POOL_KEY];
  loaded = undefined;
  vi.restoreAllMocks();
});

afterAll(async () => {
  for (const [key, value] of [
    [HEADLESS_EDITOR_WORKER_PATH_ENV, previousEnv.path],
    ['HEADLESS_EDITOR_TIMEOUT', previousEnv.timeout],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(dir, { force: true, recursive: true });
});

describe('headless editor snapshots on the worker', () => {
  it(
    'converts a large page without blocking the request thread',
    async () => {
      loaded = await loadHeadlessEditor({ path: workerPath });
      const page = docsPage(300_000);

      const { ticks, value } = await ticksDuring(() => loaded!.createAgentMarkdownSnapshot(page));

      expect(value.content).toContain('## Section 0');
      expect(loaded.getHeadlessEditorPool()?.stats().workers).toBe(1);
      expect(ticks).toBeGreaterThan(1);
    },
    LARGE_DOCUMENT_TEST_TIMEOUT_MS,
  );

  it(
    'rejects a conversion past HEADLESS_EDITOR_TIMEOUT with HeadlessEditorUnavailableError',
    async () => {
      loaded = await loadHeadlessEditor({ path: workerPath, timeoutMs: 200 });

      const snapshot = loaded.createAgentMarkdownSnapshot(docsPage(300_000));

      await expect(snapshot).rejects.toBeInstanceOf(loaded.HeadlessEditorUnavailableError);
      await expect(snapshot).rejects.toMatchObject({ reason: 'timeout' });
      // The next document converts on a fresh thread.
      await expect(loaded.createMarkdownEditorSnapshot('# Next')).resolves.toMatchObject({
        content: expect.stringContaining('# Next'),
      });
    },
    LARGE_DOCUMENT_TEST_TIMEOUT_MS,
  );

  it('keeps the agent snapshot guards on the request thread', async () => {
    loaded = await loadHeadlessEditor({ path: workerPath });

    await expect(loaded.createAgentMarkdownSnapshot('{"a":1}')).rejects.toThrow(/raw JSON/);
    expect(loaded.getHeadlessEditorPool()?.stats().workers).toBe(0);
  });

  it('converts on the request thread when the worker artifact is missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    loaded = await loadHeadlessEditor({ path: path.join(dir, 'missing/headlessEditorWorker.mjs') });

    const snapshot = await loaded.createMarkdownEditorSnapshot('# Inline');

    expect(snapshot.content).toContain('# Inline');
    expect(loaded.getHeadlessEditorPool()).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Worker not found'));
  });

  it('does not mistake a conversion error for an unavailable editor', async () => {
    loaded = await loadHeadlessEditor({ path: workerPath });
    const { editorData } = await loaded.createMarkdownEditorSnapshot('# Title');

    const error = await loaded
      .applyLiteXMLOperations({
        editorData,
        operations: [{ action: 'remove', id: 'no-such-node' }],
      })
      .catch((caught) => caught);

    expect(error.name).toBe('AgentDocumentEditRejectedError');
    expect(error).not.toBeInstanceOf(HeadlessEditorUnavailableError);
  });

  it("shares one pool across module copies and rejects with the caller's own error classes", async () => {
    const first = await loadHeadlessEditor({ path: workerPath });
    await first.createMarkdownEditorSnapshot('# First');
    // Another route bundle: a fresh copy of every module, the same process.
    loaded = await loadHeadlessEditor({ path: workerPath });
    const { editorData } = await loaded.createMarkdownEditorSnapshot('# Second');

    expect(loaded.getHeadlessEditorPool()?.stats().workers).toBe(1);

    const { AgentDocumentEditRejectedError } = await import('./editRejectedError');
    const rejected = await loaded
      .applyLiteXMLOperations({ editorData, operations: [{ action: 'remove', id: 'nope' }] })
      .catch((error) => error);
    expect(rejected).toBeInstanceOf(AgentDocumentEditRejectedError);
  });
});
