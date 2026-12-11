import { existsSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { HtmlParseError, HtmlParseTimeoutError } from './errorType';
import type { HtmlToMarkdownOptions, HtmlToMarkdownOutput } from './htmlToMarkdown';
import { htmlToMarkdown, MAX_HTML_SIZE } from './htmlToMarkdown';

/**
 * Wall time one page may spend in HTML → markdown conversion before its worker is terminated.
 * Ordinary pages up to the 1 MB cap convert in 0.03–9 s on one core (see `htmlStructure.ts`);
 * past this the page is treated like a failed parse and the crawler moves on to the next impl.
 * Override with `CRAWLER_PARSE_TIMEOUT` (ms).
 */
export const HTML_PARSE_TIMEOUT_MS = (() => {
  const value = Number(process.env.CRAWLER_PARSE_TIMEOUT);
  return Number.isFinite(value) && value > 0 ? value : 15_000;
})();

/**
 * Conversions running at the same time. Each is its own thread holding one page's DOM; further
 * pages wait for a slot (up to `HTML_PARSE_TIMEOUT_MS`).
 */
export const HTML_PARSE_MAX_CONCURRENCY = 4;

/** Heap limit of one conversion thread; a 1 MB page needs well under 200 MB. */
const HTML_PARSE_MAX_OLD_GENERATION_MB = 512;

/** Explicit path of the built worker (`htmlToMarkdownWorker.mjs`). */
export const HTML_PARSE_WORKER_PATH_ENV = 'CRAWLER_HTML_PARSE_WORKER_PATH';

/**
 * The worker is built by `build:file-parse-worker` next to the file-parse worker, so it travels with
 * it: same output directory, same `outputFileTracingIncludes` entry, same `FILE_PARSE_WORKER_PATH`
 * override when the working directory is not the app root.
 */
const WORKER_FILENAME = 'htmlToMarkdownWorker.mjs';
const DEFAULT_WORKER_DIR = 'dist/file-parse-worker';

const resolveHtmlParseWorkerPath = (): string => {
  const explicit = process.env[HTML_PARSE_WORKER_PATH_ENV];
  if (explicit) return explicit;

  const fileParseWorker = process.env.FILE_PARSE_WORKER_PATH;
  if (fileParseWorker) return path.join(path.dirname(fileParseWorker), WORKER_FILENAME);

  return path.join(/* turbopackIgnore: true */ process.cwd(), DEFAULT_WORKER_DIR, WORKER_FILENAME);
};

export type HtmlParseWorkerMessage =
  | { type: 'result'; value: HtmlToMarkdownOutput }
  | { error: { message: string; name: string }; type: 'error' };

let active = 0;
const waiting: Array<() => void> = [];

/** Resolves once a slot is free; rejects when none frees up within `timeoutMs`. */
const acquireSlot = (timeoutMs: number) =>
  new Promise<void>((resolve, reject) => {
    if (active < HTML_PARSE_MAX_CONCURRENCY) {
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
      reject(new HtmlParseTimeoutError(`No HTML parser slot became free within ${timeoutMs}ms`));
    }, timeoutMs);
    waiting.push(grant);
  });

const releaseSlot = () => {
  active -= 1;
  waiting.shift()?.();
};

/** Settles only after the thread has exited, so a slot never outlives its thread. */
const runInWorker = (worker: Worker, timeoutMs: number) =>
  new Promise<HtmlToMarkdownOutput>((resolve, reject) => {
    let message: HtmlParseWorkerMessage | undefined;
    let workerError: Error | undefined;
    let timedOut = false;

    // `terminate()` stops the thread even in the middle of synchronous code, which a timer on
    // the request thread cannot do to code running on the request thread.
    const timer = setTimeout(() => {
      timedOut = true;
      void worker.terminate();
    }, timeoutMs);

    worker.on('message', (value: HtmlParseWorkerMessage) => {
      message ??= value;
      clearTimeout(timer);
      void worker.terminate();
    });
    worker.on('error', (error) => {
      workerError ??= error;
    });
    worker.on('exit', () => {
      clearTimeout(timer);
      if (message?.type === 'result') return resolve(message.value);
      if (message?.type === 'error') {
        return reject(new HtmlParseError(`${message.error.name}: ${message.error.message}`));
      }
      if (timedOut) {
        return reject(new HtmlParseTimeoutError(`HTML parsing exceeded ${timeoutMs}ms`));
      }
      reject(
        new HtmlParseError('HTML parse worker exited without a result', { cause: workerError }),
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
 * Converts fetched HTML to markdown off the request thread, with a hard time limit.
 *
 * The conversion runs on a `worker_threads` thread that is terminated after `timeoutMs`, so a
 * pathological page can no longer freeze the event loop. Timeouts and worker failures reject like
 * any parse failure, and the crawler falls through to its next implementation.
 *
 * When the worker artifact is not there (a standalone dev server started without
 * `build:file-parse-worker`, a custom image that did not copy it), the conversion runs in-process
 * as before (likewise when the runtime cannot start a thread at all). `htmlToMarkdown` still
 * reduces structurally pathological pages to plain text there, which bounds the worst case, but
 * nothing can interrupt it. Each fallback is reported once per process.
 */
export const parseHtmlToMarkdown = async (
  html: string,
  options: HtmlToMarkdownOptions,
  { timeoutMs = HTML_PARSE_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<HtmlToMarkdownOutput> => {
  // Only what the parser reads crosses the thread boundary.
  const input = html.length > MAX_HTML_SIZE ? html.slice(0, MAX_HTML_SIZE) : html;
  const workerPath = resolveHtmlParseWorkerPath();

  if (!existsSync(workerPath)) {
    reportOnce(
      'missing',
      `[web-crawler] HTML parse worker not found at ${workerPath}; parsing on the main thread without a time limit. Build it with \`build:file-parse-worker\` or set ${HTML_PARSE_WORKER_PATH_ENV}.`,
    );
    return htmlToMarkdown(input, options);
  }

  await acquireSlot(timeoutMs);
  try {
    let worker: Worker;
    try {
      worker = new Worker(workerPath, {
        env: {},
        // Keep the parent's loaders (tsx, instrumentation preloads, ...) out of the thread.
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: HTML_PARSE_MAX_OLD_GENERATION_MB },
        workerData: { html: input, options },
      });
    } catch (error) {
      // The runtime cannot start threads at all: same fallback as a missing artifact.
      reportOnce(
        'start',
        '[web-crawler] Could not start the HTML parse worker; parsing on the main thread without a time limit.',
        error,
      );
      return htmlToMarkdown(input, options);
    }
    return await runInWorker(worker, timeoutMs);
  } finally {
    releaseSlot();
  }
};
