import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { UnsupportedFileTypeError } from '@lobechat/file-loaders';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildFileParseWorker } from '../../../../../scripts/buildFileParseWorker.mjs';
import { PARSED_FILE_CONTENT_MAX_CHARS } from '../document/parsedFileCap';
import { FILE_PARSE_WORKER_PATH_ENV } from './artifact';
import {
  chunkContentInWorker,
  FileParseError,
  parseDatasetInWorker,
  parseFileInWorker,
} from './index';

// The real build artifact in real processes: this is what a deployment runs. A 100k-row sparse range keeps
// a worker busy for ~1.5s, which on the request thread would stall every timer for as long.
const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const SPARSE_ROWS = 100_000;
// Starting a real worker and walking the sparse range can exceed Vitest's default under CI load.
const SPARSE_PARSE_TEST_TIMEOUT_MS = 20_000;
const CORRUPTED_PPTX = here(
  '../../../../../packages/file-loaders/src/loaders/pptx/fixtures/corrupted-slides.pptx',
);

let dir: string;
let SPARSE_XLSX: string;
const previousEnv = process.env[FILE_PARSE_WORKER_PATH_ENV];

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'file-parse-worker-'));
  process.env[FILE_PARSE_WORKER_PATH_ENV] = await buildFileParseWorker({
    outdir: path.join(dir, 'artifact'),
  });

  // Two cells, but a declared range of 100k x 50: `sheet_to_json` walks every empty cell of it.
  const XLSX = createRequire(here('../../../../../packages/file-loaders/package.json'))('xlsx');
  SPARSE_XLSX = path.join(dir, 'sparse-range.xlsx');
  await writeFile(
    SPARSE_XLSX,
    XLSX.write(
      {
        SheetNames: ['S'],
        Sheets: {
          S: {
            '!ref': `A1:AX${SPARSE_ROWS}`,
            'A1': { t: 's', v: 'head' },
            [`AX${SPARSE_ROWS}`]: { t: 's', v: 'tail' },
          },
        },
      },
      { bookType: 'xlsx', type: 'buffer' },
    ),
  );
}, 60_000);

afterAll(async () => {
  if (previousEnv === undefined) delete process.env[FILE_PARSE_WORKER_PATH_ENV];
  else process.env[FILE_PARSE_WORKER_PATH_ENV] = previousEnv;
  await rm(dir, { force: true, recursive: true });
});

const write = async (name: string, content: string | Uint8Array) => {
  const file = path.join(dir, name);
  await writeFile(file, content);
  return file;
};

const trackTimerProgress = () => {
  let ticks = 0;
  const interval = setInterval(() => {
    ticks += 1;
  }, 20);
  return () => {
    clearInterval(interval);
    return ticks;
  };
};

/** A one-page PDF whose properties hold NULs, which is how the software of many scanners ends them. */
const pdfWithNulInProperties = (text: string) => {
  const content = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    String.raw`<< /Producer (Scanner 1.3e\000) /Author (Studio\0002027) >>`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return String(offset).padStart(10, '0');
  });
  const size = objects.length + 1;
  const rows = ['0000000000 65535 f ', ...offsets.map((offset) => `${offset} 00000 n `)];
  return `${pdf}xref\n0 ${size}\n${rows.join('\n')}\ntrailer\n<< /Size ${size} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${pdf.length}\n%%EOF`;
};

describe('file parse worker artifact', () => {
  it('leaves no NUL in the properties of a PDF', async () => {
    const file = await write('scan.pdf', pdfWithNulInProperties('Scanned page'));
    // PostgreSQL stores neither text nor jsonb with one.
    const nul = String.raw`\u0000`;

    for (const mode of ['document', 'file'] as const) {
      const parsed = await parseFileInWorker(file, { mode });
      expect(parsed.content).toContain('Scanned page');
      expect(JSON.stringify(parsed)).not.toContain(nul);
      // The digits after one are text, not the rest of a broken escape.
      expect(parsed.metadata).toMatchObject({
        loaderSpecific: { pdfInfo: { Author: 'Studio2027', Producer: 'Scanner 1.3e' } },
      });
    }

    const chunks = await chunkContentInWorker('scan.pdf', await readFile(file));
    expect(JSON.stringify(chunks)).not.toContain(nul);
  });

  it('keeps CJK text from predefined PDF character maps', async () => {
    const file = here(
      '../../../../../packages/file-loaders/src/loaders/pdf/fixtures/predefined-cmaps.pdf',
    );
    const { content } = await parseFileInWorker(file, { mode: 'file' });

    expect(content).toContain('中文');
    expect(content).toContain('日本語');
    expect(content).toContain('한국어');
    expect(content).toContain('Total 42');
  });

  it(
    'parses a spreadsheet with a huge declared range without stalling the main thread',
    async () => {
      const stop = trackTimerProgress();
      let ticks = 0;

      const document = await parseFileInWorker(SPARSE_XLSX, {
        fileId: 'file-sparse',
        mode: 'file',
      }).finally(() => {
        ticks = stop();
      });

      expect(document.content).toContain('tail');
      // A callback ran while the parse was pending in its child process.
      expect(ticks).toBeGreaterThan(0);
    },
    SPARSE_PARSE_TEST_TIMEOUT_MS,
  );

  it(
    'parses an eval dataset spreadsheet in the same bounded worker',
    async () => {
      const content = new Uint8Array(await readFile(SPARSE_XLSX));
      const stop = trackTimerProgress();
      let ticks = 0;

      const result = await parseDatasetInWorker<{ totalCount: number }>(content, {
        filename: 'sparse.xlsx',
        preview: 50,
      }).finally(() => {
        ticks = stop();
      });

      expect(ticks).toBeGreaterThan(0);
      expect(result.totalCount).toBeGreaterThan(0);
    },
    SPARSE_PARSE_TEST_TIMEOUT_MS,
  );

  it('parses CSV datasets and reports a broken JSON dataset as a parse failure', async () => {
    await expect(
      parseDatasetInWorker<{ totalCount: number }>('a,b\n1,2\n3,4\n', { format: 'csv' }),
    ).resolves.toMatchObject({ totalCount: 2 });

    const error = await parseDatasetInWorker('{not json', { format: 'json' }).catch((e) => e);
    expect(error).toBeInstanceOf(FileParseError);
    expect(error).toMatchObject({ code: 'PARSE_FAILED' });
  });

  it('strips page wrappers for the page editor but keeps them for parseFile', async () => {
    const file = await write(
      'pages.txt',
      '<page number="1">alpha</page><page number="2">beta</page>',
    );

    const asDocument = await parseFileInWorker(file, { mode: 'document' });
    const asFile = await parseFileInWorker(file, { mode: 'file' });

    expect(asDocument.content).toBe('alphabeta');
    expect(asFile.content).toContain('<page number="1">');
  });

  it('caps oversized text inside the worker, so the main thread never receives the whole of it', async () => {
    const file = await write('huge.txt', 'a'.repeat(PARSED_FILE_CONTENT_MAX_CHARS + 100));

    const document = await parseFileInWorker(file, { mode: 'file' });

    expect(document.content).toHaveLength(PARSED_FILE_CONTENT_MAX_CHARS);
    expect(document.metadata).toMatchObject({
      originalCharCount: PARSED_FILE_CONTENT_MAX_CHARS + 100,
      truncated: true,
    });
  });

  it('keeps UnsupportedFileTypeError for files no loader handles', async () => {
    const file = await write('payload.qzx', 'binary-ish');

    const error = await parseFileInWorker(file, { mode: 'file' }).catch((e) => e);

    expect(error).toBeInstanceOf(UnsupportedFileTypeError);
    expect(error.message).toBe("Unsupported file type 'qzx' for file 'payload.qzx'.");
  });

  it('rejects a file whose pages all failed instead of returning an empty successful document', async () => {
    const error = await parseFileInWorker(CORRUPTED_PPTX, { mode: 'file' }).catch((e) => e);

    expect(error).toBeInstanceOf(FileParseError);
    expect(error).toMatchObject({ code: 'LOAD_FAILED' });
  });

  it('fails closed, without parsing on the main thread, when the artifact is missing', async () => {
    const file = await write('fine.txt', 'perfectly parseable');
    const present = process.env[FILE_PARSE_WORKER_PATH_ENV];
    process.env[FILE_PARSE_WORKER_PATH_ENV] = path.join(dir, 'nowhere/fileParseWorker.mjs');
    try {
      const error = await parseFileInWorker(file, { mode: 'file' }).catch((e) => e);

      expect(error).toBeInstanceOf(FileParseError);
      expect(error).toMatchObject({ code: 'UNAVAILABLE' });
    } finally {
      process.env[FILE_PARSE_WORKER_PATH_ENV] = present;
    }
  });
});
