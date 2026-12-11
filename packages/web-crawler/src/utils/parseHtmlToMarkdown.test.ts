import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildFileParseWorker } from '../../../../scripts/buildFileParseWorker.mjs';
import { HtmlParseTimeoutError } from './errorType';
import { HTML_PARSE_WORKER_PATH_ENV } from './htmlParseWorkerArtifact';
import { MAX_PARSE_ELEMENTS } from './htmlStructure';
import { htmlToMarkdown } from './htmlToMarkdown';
import { HTML_PARSE_MAX_CONCURRENCY, parseHtmlToMarkdown } from './parseHtmlToMarkdown';

// The real build artifact in real threads: this is what a deployment runs.
let dir: string;
let workerPath: string;
const previousEnv = process.env[HTML_PARSE_WORKER_PATH_ENV];

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'html-parse-worker-'));
  const fileParseWorker = await buildFileParseWorker({ outdir: path.join(dir, 'artifact') });
  workerPath = path.join(path.dirname(fileParseWorker), 'htmlToMarkdownWorker.mjs');
  process.env[HTML_PARSE_WORKER_PATH_ENV] = workerPath;
}, 120_000);

afterEach(() => {
  process.env[HTML_PARSE_WORKER_PATH_ENV] = workerPath;
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (previousEnv === undefined) delete process.env[HTML_PARSE_WORKER_PATH_ENV];
  else process.env[HTML_PARSE_WORKER_PATH_ENV] = previousEnv;
  await rm(dir, { force: true, recursive: true });
});

/** Longest gap between ticks of a 10 ms interval while `run` is pending: how long the event loop stalled. */
const measureEventLoopStall = async <T>(run: () => Promise<T>) => {
  let last = performance.now();
  let maxGap = 0;
  const interval = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
  }, 10);
  try {
    const result = await run().then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    return { ...result, maxGap };
  } finally {
    clearInterval(interval);
  }
};

/**
 * Stays just under the element limit, so it takes the full DOM / Readability pipeline, which
 * runs for several seconds on this structure (~14 s on one core when measured).
 */
const slowButWithinBudget = () =>
  `<html><body>${'<div><span>cell</span><a href="/x">link</a></div>'.repeat(Math.floor((MAX_PARSE_ELEMENTS - 10) / 3))}</body></html>`;

describe('parseHtmlToMarkdown', () => {
  it.each([
    { file: 'terms.html', filterOptions: {}, url: 'https://lobehub.com/terms' },
    {
      file: 'yingchao.html',
      filterOptions: { enableReadability: false, pureText: true },
      url: 'https://www.qiumiwu.com/standings/yingchao',
    },
  ])(
    'returns exactly what the in-process conversion returns for $file',
    async (item) => {
      const html = readFileSync(path.join(__dirname, 'html', item.file), 'utf8');
      const options = { filterOptions: item.filterOptions, url: item.url };

      expect(await parseHtmlToMarkdown(html, options)).toEqual(htmlToMarkdown(html, options));
    },
    20_000,
  );

  it('returns deeply nested unclosed markup as plain text without stalling the event loop', async () => {
    // ~6,000 levels: the old in-process pipeline would run for hours on this.
    const html = `<html><body>${'<div><span><font>nested text '.repeat(2000)}</body></html>`;

    const { value, maxGap } = await measureEventLoopStall(() =>
      parseHtmlToMarkdown(
        html,
        { filterOptions: {}, url: 'https://example.com' },
        { timeoutMs: 5000 },
      ),
    );

    expect(value?.content.startsWith('nested text')).toBe(true);
    expect(maxGap).toBeLessThan(500);
  }, 20_000);

  it('terminates a conversion that runs past the limit, without stalling the event loop', async () => {
    const start = performance.now();
    const { error, maxGap } = await measureEventLoopStall(() =>
      parseHtmlToMarkdown(
        slowButWithinBudget(),
        { filterOptions: {}, url: 'https://example.com' },
        { timeoutMs: 1000 },
      ),
    );
    const elapsed = performance.now() - start;

    expect(error).toBeInstanceOf(HtmlParseTimeoutError);
    expect(elapsed).toBeGreaterThanOrEqual(1000);
    expect(elapsed).toBeLessThan(5000);
    expect(maxGap).toBeLessThan(500);
  }, 20_000);

  it('refuses a conversion that cannot get a thread within the limit', async () => {
    const options = { filterOptions: {}, url: 'https://example.com' };
    const busy = Array.from({ length: HTML_PARSE_MAX_CONCURRENCY }, () =>
      parseHtmlToMarkdown(slowButWithinBudget(), options, { timeoutMs: 2000 }).catch(
        (error: unknown) => error,
      ),
    );

    await expect(parseHtmlToMarkdown('<p>queued</p>', options, { timeoutMs: 200 })).rejects.toThrow(
      /No HTML parser slot/,
    );

    for (const error of await Promise.all(busy))
      expect(error).toBeInstanceOf(HtmlParseTimeoutError);

    // The slots are free again once the threads have exited.
    expect((await parseHtmlToMarkdown('<p>after</p>', options)).content).toBe('after');
  }, 20_000);

  it('converts in-process and warns once when the worker artifact is missing', async () => {
    process.env[HTML_PARSE_WORKER_PATH_ENV] = path.join(dir, 'missing/htmlToMarkdownWorker.mjs');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const options = { filterOptions: {}, url: 'https://example.com' };

    const first = await parseHtmlToMarkdown('<p>fallback one</p>', options);
    const second = await parseHtmlToMarkdown('<p>fallback two</p>', options);

    expect(first.content).toBe('fallback one');
    expect(second.content).toBe('fallback two');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('HTML parse worker not found');
  });
});
