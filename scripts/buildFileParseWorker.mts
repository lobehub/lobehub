/**
 * Builds the file-parse worker (`apps/server/src/services/fileParse/worker.ts`) into one
 * self-contained ESM file: `dist/file-parse-worker/fileParseWorker.mjs`.
 *
 * The web crawler's HTML → markdown worker
 * (`packages/web-crawler/src/utils/htmlToMarkdownWorker.ts`) is built into the same directory as
 * `htmlToMarkdownWorker.mjs`, so it ships wherever the file-parse worker does. So are the chat PDF
 * export worker (`pdfExportWorker.mjs`), the document headless editor worker
 * (`headlessEditorWorker.mjs`) and the Loro room worker (`loroRoomWorker.mjs`, loro-crdt with its
 * WebAssembly inlined).
 *
 * Every parser (pdfjs and its fake worker, mammoth, xlsx, officeparser, word-extractor, papaparse)
 * is inlined. Ship the directory including the PDF character maps alongside the worker:
 * Next standalone (`outputFileTracingIncludes`), and any other image that runs the server.
 *
 *   bun run build:file-parse-worker            # build + smoke check
 *   FILE_PARSE_WORKER_PATH=/app/.../fileParseWorker.mjs   # where a deployment keeps it
 */
import { fork } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(appRoot, 'package.json'));

const FILE_PARSE_WORKER_ENTRY = 'apps/server/src/services/fileParse/worker.ts';
const FILE_PARSE_WORKER_OUTDIR = path.join(appRoot, 'dist/file-parse-worker');
const FILE_PARSE_WORKER_FILENAME = 'fileParseWorker.mjs';
const HTML_PARSE_WORKER_ENTRY = 'packages/web-crawler/src/utils/htmlToMarkdownWorker.ts';
const HTML_PARSE_WORKER_FILENAME = 'htmlToMarkdownWorker.mjs';
const PDF_EXPORT_WORKER_ENTRY = 'apps/server/src/services/pdfExport/worker.ts';
const PDF_EXPORT_WORKER_FILENAME = 'pdfExportWorker.mjs';
const HEADLESS_EDITOR_WORKER_ENTRY = 'apps/server/src/services/headlessEditorWorker/worker.ts';
const HEADLESS_EDITOR_WORKER_FILENAME = 'headlessEditorWorker.mjs';
const LORO_ROOM_WORKER_ENTRY = 'apps/server/src/services/pageCollab/loroRoomWorker/worker.ts';
const LORO_ROOM_WORKER_FILENAME = 'loroRoomWorker.mjs';

interface BuildOptions {
  outdir?: string;
}

/** Runs one job on a fresh thread of the built worker and returns its message. */
const runWorkerOnce = (workerPath: string, workerData: unknown) =>
  new Promise<any>((resolve, reject) => {
    let message: unknown;
    const worker = new Worker(workerPath, { env: {}, execArgv: [], workerData });
    worker.on('message', (value) => (message = value));
    worker.on('error', reject);
    worker.on('exit', () =>
      message ? resolve(message) : reject(new Error('worker exited without a result')),
    );
  });

/**
 * Runs the built worker on a text file, a CSV dataset and the two chunk jobs that load the heavy
 * dependencies (an xlsx through exceljs, markdown through the splitter): proves it starts, and
 * that what the knowledge base needs is inside the file and not only importable.
 */
const smokeCheckFileParseWorker = async (workerPath: string) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'file-parse-smoke-'));
  try {
    const textFile = path.join(scratch, 'smoke.txt');
    await writeFile(textFile, 'file parse worker smoke');

    const run = (workerData: object) =>
      new Promise<any>((resolve, reject) => {
        let message: unknown;
        const child = fork(workerPath, {
          env: {} as NodeJS.ProcessEnv,
          execArgv: [],
          serialization: 'advanced',
          timeout: 60_000,
        });
        child.on('message', (value) => (message = value));
        child.on('error', reject);
        child.on('close', () =>
          message ? resolve(message) : reject(new Error('parser exited without a result')),
        );
        child.send(workerData);
      });

    const file = await run({ filePath: textFile, kind: 'file', mode: 'file' });
    if (file.type !== 'result' || !file.value.content.includes('smoke')) {
      throw new Error(`file job failed: ${JSON.stringify(file)}`);
    }
    const dataset = await run({
      content: 'a,b\n1,2\n',
      kind: 'dataset',
      options: { format: 'csv' },
    });
    if (dataset.type !== 'result' || dataset.value.totalCount !== 1) {
      throw new Error(`dataset job failed: ${JSON.stringify(dataset)}`);
    }

    const { Workbook } = require('exceljs') as typeof import('exceljs');
    const workbook = new Workbook();
    workbook.addWorksheet('Smoke').addRows([['name'], ['chunk smoke']]);
    const xlsx = await run({
      content: new Uint8Array(await workbook.xlsx.writeBuffer()),
      filename: 'smoke.xlsx',
      kind: 'chunk',
    });
    if (xlsx.type !== 'result' || xlsx.value[0]?.pageContent !== 'name: chunk smoke') {
      throw new Error(`xlsx chunk job failed: ${JSON.stringify(xlsx)}`);
    }
    const markdown = await run({
      content: new TextEncoder().encode('# smoke\n\nchunk smoke'),
      filename: 'smoke.md',
      kind: 'chunk',
    });
    if (markdown.type !== 'result' || !markdown.value[0]?.pageContent.includes('chunk smoke')) {
      throw new Error(`markdown chunk job failed: ${JSON.stringify(markdown)}`);
    }
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
};

/** Converts an article (full pipeline) and a deeply nested page (plain-text fallback). */
const smokeCheckHtmlParseWorker = async (workerPath: string) => {
  const options = { filterOptions: {}, url: 'https://example.com/' };
  const article = await runWorkerOnce(workerPath, {
    html: '<html><head><title>Smoke</title></head><body><article><h1>Smoke</h1><p>html parse worker smoke</p></article></body></html>',
    options,
  });
  if (article.type !== 'result' || !article.value.content.includes('html parse worker smoke')) {
    throw new Error(`html parse job failed: ${JSON.stringify(article)}`);
  }
  const nested = await runWorkerOnce(workerPath, { html: '<div>deep'.repeat(5000), options });
  if (nested.type !== 'result' || !nested.value.content.startsWith('deep')) {
    throw new Error(`nested html parse job failed: ${JSON.stringify(nested).slice(0, 500)}`);
  }
};

/**
 * Renders a short document with a font that ships inside the repository's dependencies (pdfjs'
 * Liberation Sans): proves pdfkit, fontkit and the line breaker run from the bundle alone, without
 * the data files pdfkit keeps next to its own sources.
 */
const smokeCheckPdfExportWorker = async (workerPath: string) => {
  const fontPath = path.join(
    path.dirname(require.resolve('pdfjs-dist/package.json')),
    'standard_fonts/LiberationSans-Regular.ttf',
  );
  const font = new Uint8Array(await readFile(fontPath));
  const pdf = await runWorkerOnce(workerPath, {
    content: '# Smoke\n\npdf export worker smoke\n\n- item',
    font,
    title: 'Smoke',
  });
  if (pdf.type !== 'result' || Buffer.from(pdf.value).subarray(0, 5).toString() !== '%PDF-') {
    throw new Error(`pdf export job failed: ${JSON.stringify(pdf).slice(0, 500)}`);
  }
};

/**
 * Sends one job to a fresh thread of the long-lived headless editor worker and returns its answer.
 */
const runHeadlessEditorWorkerOnce = (workerPath: string, job: unknown) =>
  new Promise<any>((resolve, reject) => {
    const worker = new Worker(workerPath, { env: {}, execArgv: [] });
    worker.on('message', (value) => {
      resolve(value);
      void worker.terminate();
    });
    worker.on('error', reject);
    worker.on('exit', () => reject(new Error('worker exited without a result')));
    worker.postMessage({ id: 1, job });
  });

/**
 * Converts Markdown with the page plugins (a heading list item needs RichListDocumentPlugin) and
 * applies a LiteXML edit: proves the editor, its plugins and the LiteXML runtime are all inside
 * the file.
 */
const smokeCheckHeadlessEditorWorker = async (workerPath: string) => {
  const markdown = await runHeadlessEditorWorkerOnce(workerPath, {
    content: '# Smoke\n\n1. ## Heading item\n2. headless editor worker smoke\n',
    kind: 'markdownToSnapshot',
  });
  if (
    markdown.type !== 'result' ||
    !markdown.value.content.includes('headless editor worker smoke') ||
    !JSON.stringify(markdown.value.editorData).includes('"listHeading":"h2"')
  ) {
    throw new Error(
      `headless editor markdown job failed: ${JSON.stringify(markdown).slice(0, 500)}`,
    );
  }
  const edited = await runHeadlessEditorWorkerOnce(workerPath, {
    kind: 'applyLiteXML',
    params: {
      editorData: markdown.value.editorData,
      operations: [{ action: 'remove', id: markdown.value.editorData.root.children[0].id }],
    },
  });
  if (edited.type !== 'result' || edited.value.content.includes('# Smoke')) {
    throw new Error(`headless editor LiteXML job failed: ${JSON.stringify(edited).slice(0, 500)}`);
  }
};

/**
 * Seeds a Loro room from a page and projects it back on fresh threads: proves loro-crdt (with its
 * WebAssembly inlined), the editor's Loro binding and the page plugins are all inside the file.
 */
const smokeCheckLoroRoomWorker = async (workerPath: string) => {
  const markdown = await runHeadlessEditorWorkerOnce(
    path.join(path.dirname(workerPath), HEADLESS_EDITOR_WORKER_FILENAME),
    { content: '# Smoke\n\nloro room worker smoke\n', kind: 'markdownToSnapshot' },
  );
  const seed = await runHeadlessEditorWorkerOnce(workerPath, {
    editorData: markdown.value?.editorData,
    kind: 'loroSeed',
    title: 'Smoke',
  });
  if (seed.type !== 'result' || !(seed.value.update instanceof Uint8Array)) {
    throw new Error(`loro room seed job failed: ${JSON.stringify(seed).slice(0, 500)}`);
  }
  const projected = await runHeadlessEditorWorkerOnce(workerPath, {
    kind: 'loroProject',
    state: seed.value.update,
  });
  if (
    projected.type !== 'result' ||
    !projected.value.markdown.includes('loro room worker smoke') ||
    projected.value.title !== 'Smoke'
  ) {
    throw new Error(`loro room project job failed: ${JSON.stringify(projected).slice(0, 500)}`);
  }
};

/**
 * loro-crdt's Node build reads its WebAssembly from a file next to its sources, which a bundle
 * does not have; its `base64` build carries the same module inline.
 */
const inlineLoroWasmPlugin = {
  name: 'inline-loro-wasm',
  setup(build: import('esbuild').PluginBuild) {
    const inlined = require.resolve('loro-crdt/base64');
    build.onResolve({ filter: /^loro-crdt$/ }, () => ({ path: inlined }));
  },
};

export const buildFileParseWorker = async ({
  outdir = FILE_PARSE_WORKER_OUTDIR,
}: BuildOptions = {}) => {
  const { build } = require('esbuild') as typeof import('esbuild');
  await rm(outdir, { force: true, recursive: true });
  await mkdir(outdir, { recursive: true });

  await build({
    absWorkingDir: appRoot,
    banner: {
      // CommonJS dependencies inlined into an ES module still call `require`.
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
    bundle: true,
    conditions: ['node'],
    entryPoints: {
      fileParseWorker: FILE_PARSE_WORKER_ENTRY,
      headlessEditorWorker: HEADLESS_EDITOR_WORKER_ENTRY,
      htmlToMarkdownWorker: HTML_PARSE_WORKER_ENTRY,
      loroRoomWorker: LORO_ROOM_WORKER_ENTRY,
      pdfExportWorker: PDF_EXPORT_WORKER_ENTRY,
    },
    format: 'esm',
    logLevel: 'warning',
    outExtension: { '.js': '.mjs' },
    outdir,
    platform: 'node',
    plugins: [inlineLoroWasmPlugin],
    target: 'node24',
    tsconfig: path.join(appRoot, 'tsconfig.json'),
  });

  // Preserve PDF.js's predefined CJK character maps and their license for offline parsing.
  const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
  await cp(path.join(pdfjsDir, 'cmaps'), path.join(outdir, 'cmaps'), { recursive: true });

  const workerPath = path.join(outdir, FILE_PARSE_WORKER_FILENAME);
  const htmlWorkerPath = path.join(outdir, HTML_PARSE_WORKER_FILENAME);
  const pdfWorkerPath = path.join(outdir, PDF_EXPORT_WORKER_FILENAME);
  const headlessEditorWorkerPath = path.join(outdir, HEADLESS_EDITOR_WORKER_FILENAME);
  const loroRoomWorkerPath = path.join(outdir, LORO_ROOM_WORKER_FILENAME);
  await smokeCheckFileParseWorker(workerPath);
  await smokeCheckHtmlParseWorker(htmlWorkerPath);
  await smokeCheckPdfExportWorker(pdfWorkerPath);
  await smokeCheckHeadlessEditorWorker(headlessEditorWorkerPath);
  await smokeCheckLoroRoomWorker(loroRoomWorkerPath);
  for (const built of [
    workerPath,
    htmlWorkerPath,
    pdfWorkerPath,
    headlessEditorWorkerPath,
    loroRoomWorkerPath,
  ]) {
    const { size } = await stat(built);
    console.info(`[file-parse-worker] built ${built} (${(size / 1024 / 1024).toFixed(1)} MiB)`);
  }
  return workerPath;
};

const isMainModule = () => {
  const entry = process.argv[1];
  return !!entry && import.meta.url === pathToFileURL(path.resolve(entry)).href;
};

if (isMainModule()) {
  buildFileParseWorker().catch((error) => {
    console.error('[file-parse-worker] build failed:', error);
    process.exit(1);
  });
}
