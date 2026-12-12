import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildFileParseWorker } from '../../../../../scripts/buildFileParseWorker.mjs';
import { PDF_EXPORT_WORKER_PATH_ENV } from './artifact';
import {
  generatePdfFromMarkdown,
  PDF_EXPORT_MAX_CONCURRENCY,
  PdfExportError,
  PdfExportTimeoutError,
} from './index';

// The real build artifact in real threads: this is what a deployment runs.
let dir: string;
let workerPath: string;
/**
 * A worker that spins forever in synchronous code and never answers: the stand-in for a document
 * that would keep the layout busy for minutes, without depending on how fast the machine is.
 */
let spinningWorkerPath: string;
/** A worker that answers with an error, like a layout that threw. */
let failingWorkerPath: string;
const previousEnv = process.env[PDF_EXPORT_WORKER_PATH_ENV];

// A small font that ships with a dependency, instead of the CJK font the export downloads.
const font = readFileSync(
  path.join(
    path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')),
    'standard_fonts/LiberationSans-Regular.ttf',
  ),
);

beforeAll(async () => {
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(font)));
  dir = await mkdtemp(path.join(tmpdir(), 'pdf-export-worker-'));
  const fileParseWorker = await buildFileParseWorker({ outdir: path.join(dir, 'artifact') });
  workerPath = path.join(path.dirname(fileParseWorker), 'pdfExportWorker.mjs');
  spinningWorkerPath = path.join(dir, 'spinningWorker.mjs');
  await writeFile(spinningWorkerPath, 'for (;;) {}\n');
  failingWorkerPath = path.join(dir, 'failingWorker.mjs');
  await writeFile(
    failingWorkerPath,
    "import { parentPort } from 'node:worker_threads';\nparentPort.postMessage({ type: 'error', error: { name: 'Error', message: 'layout broke' } });\n",
  );
  process.env[PDF_EXPORT_WORKER_PATH_ENV] = workerPath;
}, 120_000);

afterEach(() => {
  process.env[PDF_EXPORT_WORKER_PATH_ENV] = workerPath;
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  if (previousEnv === undefined) delete process.env[PDF_EXPORT_WORKER_PATH_ENV];
  else process.env[PDF_EXPORT_WORKER_PATH_ENV] = previousEnv;
  await rm(dir, { force: true, recursive: true });
});

/** A macrotask on the request thread; it only resolves while the event loop is free to run timers. */
const nextTimer = () => new Promise<'timer'>((resolve) => setTimeout(() => resolve('timer'), 20));

const pageCount = (pdf: Buffer) => pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length ?? 0;

describe('generatePdfFromMarkdown', () => {
  it('renders the markdown on the worker thread', async () => {
    const markdown = `# Title\n\n${'A paragraph of exported chat. '.repeat(40)}\n\n- one\n- two\n\n\`\`\`\ncode\n\`\`\`\n`;

    const pdf = await generatePdfFromMarkdown(markdown.repeat(20), 'Export');

    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pageCount(pdf)).toBeGreaterThan(1);
  }, 20_000);

  it('keeps the event loop running while an export is busy, then terminates it at the limit', async () => {
    process.env[PDF_EXPORT_WORKER_PATH_ENV] = spinningWorkerPath;
    const render = generatePdfFromMarkdown('busy', undefined, { timeoutMs: 1000 });
    render.catch(() => {});

    // The request thread still runs timers while the thread spins.
    expect(await Promise.race([render.then(() => 'rendered'), nextTimer()])).toBe('timer');
    await expect(render).rejects.toBeInstanceOf(PdfExportTimeoutError);

    // The thread was terminated and its slot released: the next export runs normally.
    process.env[PDF_EXPORT_WORKER_PATH_ENV] = workerPath;
    const pdf = await generatePdfFromMarkdown('after');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  }, 20_000);

  it('refuses an export that cannot get a thread within the limit', async () => {
    process.env[PDF_EXPORT_WORKER_PATH_ENV] = spinningWorkerPath;
    const busy = Array.from({ length: PDF_EXPORT_MAX_CONCURRENCY }, () =>
      generatePdfFromMarkdown('busy', undefined, { timeoutMs: 2000 }).catch(
        (error: unknown) => error,
      ),
    );

    await expect(generatePdfFromMarkdown('queued', undefined, { timeoutMs: 200 })).rejects.toThrow(
      /No PDF export slot/,
    );

    for (const error of await Promise.all(busy))
      expect(error).toBeInstanceOf(PdfExportTimeoutError);

    // The slots are free again once the threads have exited.
    process.env[PDF_EXPORT_WORKER_PATH_ENV] = workerPath;
    const pdf = await generatePdfFromMarkdown('after');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  }, 20_000);

  it('counts the wait for a slot against the same time limit', async () => {
    process.env[PDF_EXPORT_WORKER_PATH_ENV] = spinningWorkerPath;
    const busy = Array.from({ length: PDF_EXPORT_MAX_CONCURRENCY }, () =>
      generatePdfFromMarkdown('busy', undefined, { timeoutMs: 1000 }).catch(() => {}),
    );
    const timers = vi.spyOn(globalThis, 'setTimeout');

    // Waits ~1 s for a slot, then its thread spins until the limit.
    await expect(
      generatePdfFromMarkdown('queued', undefined, { timeoutMs: 1500 }),
    ).rejects.toBeInstanceOf(PdfExportTimeoutError);

    // The wait for a slot gets the whole budget; the render only what is left of it.
    expect(timers.mock.calls.filter(([, delay]) => delay === 1500)).toHaveLength(1);
    expect(timers.mock.calls.some(([, delay]) => (delay ?? 1500) < 1500)).toBe(true);

    await Promise.all(busy);
  }, 20_000);

  it('rejects with the error the layout reported', async () => {
    process.env[PDF_EXPORT_WORKER_PATH_ENV] = failingWorkerPath;

    const error = await generatePdfFromMarkdown('x').catch((error: unknown) => error);

    expect(error).toBeInstanceOf(PdfExportError);
    expect(error).not.toBeInstanceOf(PdfExportTimeoutError);
    expect((error as Error).message).toBe('Error: layout broke');
  });

  it('renders in-process and warns once when the worker artifact is missing', async () => {
    process.env[PDF_EXPORT_WORKER_PATH_ENV] = path.join(dir, 'missing/pdfExportWorker.mjs');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const first = await generatePdfFromMarkdown('fallback one');
    const second = await generatePdfFromMarkdown('fallback two');

    expect(first.subarray(0, 5).toString()).toBe('%PDF-');
    expect(second.subarray(0, 5).toString()).toBe('%PDF-');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('PDF export worker not found');
  });
});
