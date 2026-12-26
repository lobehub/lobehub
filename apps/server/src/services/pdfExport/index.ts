import { existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

import { PDF_EXPORT_WORKER_PATH_ENV, resolvePdfExportWorkerPath } from './artifact';
import { markdownToPdf } from './markdownToPdf';
import type { PdfExportWorkerMessage } from './protocol';
import { PdfExportError, PdfExportTimeoutError } from './protocol';

export { PdfExportError, PdfExportTimeoutError } from './protocol';

/**
 * Wall time one export may take in total, waiting for a free thread included, before it is
 * refused. A long conversation with a CJK font takes a few seconds; past this the worker is
 * terminated. Override with `PDF_EXPORT_TIMEOUT` (ms).
 */
export const PDF_EXPORT_TIMEOUT_MS = (() => {
  const value = Number(process.env.PDF_EXPORT_TIMEOUT);
  return Number.isFinite(value) && value > 0 ? value : 60_000;
})();

/** Exports laid out at the same time. Each holds a core; further exports wait for a slot. */
export const PDF_EXPORT_MAX_CONCURRENCY = 2;

/** Heap limit of one export thread: the parsed font plus one document. */
const PDF_EXPORT_MAX_OLD_GENERATION_MB = 512;

const REGULAR_FONT_URL =
  'https://cdn.jsdelivr.net/gh/adobe-fonts/source-han-sans@2.004R/OTF/SimplifiedChinese/SourceHanSansSC-Regular.otf';

let regularFontCache: Uint8Array | null = null;

/**
 * Downloads the font once per process. It is kept in shared memory, so every export thread reads
 * the same bytes instead of receiving its own copy of a 16 MB file.
 */
const loadRegularFont = async (): Promise<Uint8Array> => {
  if (regularFontCache) return regularFontCache;

  const response = await fetch(REGULAR_FONT_URL);
  if (!response.ok) {
    throw new Error(`Failed to fetch font from CDN: ${response.status} ${response.statusText}`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  const shared = new Uint8Array(new SharedArrayBuffer(bytes.byteLength));
  shared.set(bytes);
  regularFontCache = shared;

  return shared;
};

let active = 0;
const waiting: Array<() => void> = [];

/** Resolves once a slot is free; rejects when none frees up within `timeoutMs`. */
const acquireSlot = (timeoutMs: number) =>
  new Promise<void>((resolve, reject) => {
    if (active < PDF_EXPORT_MAX_CONCURRENCY) {
      active += 1;
      return resolve();
    }
    const grant = () => {
      clearTimeout(timer);
      active += 1;
      resolve();
    };
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(grant), 1);
      reject(new PdfExportTimeoutError(`No PDF export slot became free within ${timeoutMs}ms`));
    }, timeoutMs);
    waiting.push(grant);
  });

const releaseSlot = () => {
  active -= 1;
  waiting.shift()?.();
};

/** Settles only after the thread has exited, so a slot never outlives its thread. */
const runInWorker = (worker: Worker, remainingMs: number, timeoutMs: number) =>
  new Promise<Buffer>((resolve, reject) => {
    let message: PdfExportWorkerMessage | undefined;
    let workerError: Error | undefined;
    let timedOut = false;

    // `terminate()` stops the thread even in the middle of synchronous layout, which a timer on
    // the request thread cannot do to code running on the request thread.
    const timer = setTimeout(() => {
      timedOut = true;
      void worker.terminate();
    }, remainingMs);

    worker.on('message', (value: PdfExportWorkerMessage) => {
      message ??= value;
      clearTimeout(timer);
      void worker.terminate();
    });
    worker.on('error', (error) => {
      workerError ??= error;
    });
    worker.on('exit', () => {
      clearTimeout(timer);
      if (message?.type === 'result') {
        const { value } = message;
        return resolve(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
      if (message?.type === 'error') {
        return reject(new PdfExportError(`${message.error.name}: ${message.error.message}`));
      }
      if (timedOut) {
        return reject(new PdfExportTimeoutError(`PDF export exceeded ${timeoutMs}ms`));
      }
      reject(
        new PdfExportError('PDF export worker exited without a result', { cause: workerError }),
      );
    });
  });

const reportOnce = (() => {
  const reported = new Set<string>();
  return (key: string, message: string, error?: unknown) => {
    if (reported.has(key)) return;
    reported.add(key);
    console.warn(message, ...(error ? [error] : []));
  };
})();

/**
 * Renders markdown as a PDF off the request thread, with a hard time limit.
 *
 * Layout runs on a `worker_threads` thread that is terminated after `timeoutMs`, so a long
 * conversation no longer freezes every other request on the server while it is laid out.
 *
 * When the worker artifact is not there (a dev server started without `build:file-parse-worker`, a
 * custom image that did not copy it), or the runtime cannot start a thread, the export runs
 * in-process as before, without a time limit. Each fallback is reported once per process.
 */
export const generatePdfFromMarkdown = async (
  content: string,
  title?: string,
  { timeoutMs = PDF_EXPORT_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<Buffer> => {
  const font = await loadRegularFont();
  const input = { content, font, title };
  const workerPath = resolvePdfExportWorkerPath();

  if (!existsSync(workerPath)) {
    reportOnce(
      'missing',
      `[pdf-export] PDF export worker not found at ${workerPath}; rendering on the main thread without a time limit. Build it with \`build:file-parse-worker\` or set ${PDF_EXPORT_WORKER_PATH_ENV}.`,
    );
    return markdownToPdf(input);
  }

  // One budget for the whole export: time spent waiting for a slot is taken off the render.
  const deadline = Date.now() + timeoutMs;
  await acquireSlot(timeoutMs);
  try {
    let worker: Worker;
    try {
      worker = new Worker(workerPath, {
        env: {},
        // Keep the parent's loaders (tsx, instrumentation preloads, ...) out of the thread.
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: PDF_EXPORT_MAX_OLD_GENERATION_MB },
        workerData: input,
      });
    } catch (error) {
      reportOnce(
        'start',
        '[pdf-export] Could not start the PDF export worker; rendering on the main thread without a time limit.',
        error,
      );
      return markdownToPdf(input);
    }
    return await runInWorker(worker, Math.max(deadline - Date.now(), 0), timeoutMs);
  } finally {
    releaseSlot();
  }
};
