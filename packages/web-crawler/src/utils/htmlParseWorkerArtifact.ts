import path from 'node:path';

/** Explicit path of the built worker (`htmlToMarkdownWorker.mjs`). */
export const HTML_PARSE_WORKER_PATH_ENV = 'CRAWLER_HTML_PARSE_WORKER_PATH';

/**
 * Where `build:file-parse-worker` writes the HTML worker, relative to the app root: next to the
 * file-parse worker, so it travels with it (same output directory, same
 * `outputFileTracingIncludes` entry).
 */
const HTML_PARSE_WORKER_RELATIVE_PATH = 'dist/file-parse-worker/htmlToMarkdownWorker.mjs';

/**
 * Kept in its own module, like the file-parse worker's `artifact.ts`: the thread is started by
 * absolute path, and a path the bundler can partly evaluate at the `new Worker()` call site would
 * make it trace (and try to compile) the whole project as the worker's sources.
 *
 * Resolution order: `CRAWLER_HTML_PARSE_WORKER_PATH`, then next to `FILE_PARSE_WORKER_PATH`
 * (deployments whose working directory is not the app root set that one already), then the
 * default location under the working directory.
 */
export const resolveHtmlParseWorkerPath = (): string => {
  const explicit = process.env[HTML_PARSE_WORKER_PATH_ENV];
  if (explicit) return explicit;

  const fileParseWorker = process.env.FILE_PARSE_WORKER_PATH;
  if (fileParseWorker) {
    return path.join(path.dirname(fileParseWorker), path.basename(HTML_PARSE_WORKER_RELATIVE_PATH));
  }

  return path.join(/* turbopackIgnore: true */ process.cwd(), HTML_PARSE_WORKER_RELATIVE_PATH);
};
