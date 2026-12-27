import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildFileParseWorker } from '../../../../scripts/buildFileParseWorker.mjs';
import { HtmlParseTimeoutError } from './errorType';
import { HTML_PARSE_WORKER_PATH_ENV } from './htmlParseWorkerArtifact';
import { htmlToMarkdown } from './htmlToMarkdown';
import { HTML_PARSE_MAX_CONCURRENCY, parseHtmlToMarkdown } from './parseHtmlToMarkdown';

// The real build artifact in real threads: this is what a deployment runs.
let dir: string;
let workerPath: string;
/**
 * A worker that spins forever in synchronous code and never answers: the stand-in for a page that
 * would keep the parser busy for minutes, without depending on how fast the machine parses.
 */
let spinningWorkerPath: string;
const previousEnv = process.env[HTML_PARSE_WORKER_PATH_ENV];

const options = { filterOptions: {}, url: 'https://example.com' };

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'html-parse-worker-'));
  const fileParseWorker = await buildFileParseWorker({ outdir: path.join(dir, 'artifact') });
  workerPath = path.join(path.dirname(fileParseWorker), 'htmlToMarkdownWorker.mjs');
  spinningWorkerPath = path.join(dir, 'spinningWorker.mjs');
  await writeFile(spinningWorkerPath, 'for (;;) {}\n');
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

/** A macrotask on the request thread; it only resolves while the event loop is free to run timers. */
const nextTimer = () => new Promise<'timer'>((resolve) => setTimeout(() => resolve('timer'), 20));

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
      const itemOptions = { filterOptions: item.filterOptions, url: item.url };

      expect(await parseHtmlToMarkdown(html, itemOptions)).toEqual(
        htmlToMarkdown(html, itemOptions),
      );
    },
    20_000,
  );

  it('returns deeply nested unclosed markup as plain text', async () => {
    // ~6,000 levels: the old in-process pipeline would run for hours on this.
    const html = `<html><body>${'<div><span><font>nested text '.repeat(2000)}</body></html>`;

    const result = await parseHtmlToMarkdown(html, options);

    expect(result.content.startsWith('nested text')).toBe(true);
    expect(result.content.split('nested text')).toHaveLength(2001);
  }, 20_000);

  it('keeps the event loop running while a conversion is busy, then terminates it at the limit', async () => {
    process.env[HTML_PARSE_WORKER_PATH_ENV] = spinningWorkerPath;
    const parse = parseHtmlToMarkdown('<p>x</p>', options, { timeoutMs: 1000 });
    parse.catch(() => {});

    // The request thread still runs timers while the thread spins.
    expect(await Promise.race([parse.then(() => 'parsed'), nextTimer()])).toBe('timer');
    await expect(parse).rejects.toBeInstanceOf(HtmlParseTimeoutError);

    // The thread was terminated and its slot released: the next conversion runs normally.
    process.env[HTML_PARSE_WORKER_PATH_ENV] = workerPath;
    expect((await parseHtmlToMarkdown('<p>after</p>', options)).content).toBe('after');
  }, 20_000);

  it('refuses a conversion that cannot get a thread within the limit', async () => {
    process.env[HTML_PARSE_WORKER_PATH_ENV] = spinningWorkerPath;
    const busy = Array.from({ length: HTML_PARSE_MAX_CONCURRENCY }, () =>
      parseHtmlToMarkdown('<p>busy</p>', options, { timeoutMs: 2000 }).catch(
        (error: unknown) => error,
      ),
    );

    await expect(parseHtmlToMarkdown('<p>queued</p>', options, { timeoutMs: 200 })).rejects.toThrow(
      /No HTML parser slot/,
    );

    for (const error of await Promise.all(busy))
      expect(error).toBeInstanceOf(HtmlParseTimeoutError);

    // The slots are free again once the threads have exited.
    process.env[HTML_PARSE_WORKER_PATH_ENV] = workerPath;
    expect((await parseHtmlToMarkdown('<p>after</p>', options)).content).toBe('after');
  }, 20_000);

  it('converts in-process and warns once when the worker artifact is missing', async () => {
    process.env[HTML_PARSE_WORKER_PATH_ENV] = path.join(dir, 'missing/htmlToMarkdownWorker.mjs');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const first = await parseHtmlToMarkdown('<p>fallback one</p>', options);
    const second = await parseHtmlToMarkdown('<p>fallback two</p>', options);

    expect(first.content).toBe('fallback one');
    expect(second.content).toBe('fallback two');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('HTML parse worker not found');
  });
});
