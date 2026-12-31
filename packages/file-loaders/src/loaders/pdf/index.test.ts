// @vitest-environment node
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileLoaderInterface } from '../../types';
import { PdfLoader, resolveCMapUrl } from './index';

vi.mock('node:module', { spy: true });

// Ensure you have placed a test.pdf file in the fixtures directory
const fixturePath = (filename: string) => path.join(__dirname, `./fixtures/${filename}`);

let loader: FileLoaderInterface;

const testFile = fixturePath('test.pdf');
const nonExistentFile = fixturePath('nonexistent.pdf');

beforeEach(() => {
  loader = new PdfLoader();
});

describe('PdfLoader', () => {
  describe('resolveCMapUrl', () => {
    it('uses a cmaps directory shipped next to the bundle', async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'pdf-cmaps-'));
      try {
        const bundled = path.join(dir, 'cmaps');
        await mkdir(bundled);
        const from = pathToFileURL(path.join(dir, 'index.js'));

        expect(resolveCMapUrl(from, () => undefined)).toBe(`${bundled.replaceAll('\\', '/')}/`);
      } finally {
        await rm(dir, { force: true, recursive: true });
      }
    });

    it('returns undefined instead of throwing when no cmaps are available', async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'pdf-cmaps-'));
      try {
        const from = pathToFileURL(path.join(dir, 'index.js'));

        expect(
          resolveCMapUrl(from, () => {
            throw new Error("Cannot find module 'pdfjs-dist/package.json'");
          }),
        ).toBeUndefined();
      } finally {
        await rm(dir, { force: true, recursive: true });
      }
    });

    it('falls back to the installed pdfjs-dist package when no bundled maps exist', async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'pdf-cmaps-'));
      try {
        const installed = path.join(dir, 'pdfjs-dist');
        await mkdir(path.join(installed, 'cmaps'), { recursive: true });
        const from = pathToFileURL(path.join(dir, 'bundle/index.js'));

        expect(resolveCMapUrl(from, () => path.join(installed, 'cmaps'))).toBe(
          `${path.join(installed, 'cmaps').replaceAll('\\', '/')}/`,
        );
      } finally {
        await rm(dir, { force: true, recursive: true });
      }
    });
  });

  it('reads a PDF with embedded mappings when pdfjs-dist cannot be resolved', async () => {
    const bundledRequire = createRequire(import.meta.url);
    const resolve = vi.spyOn(bundledRequire, 'resolve').mockImplementation(() => {
      throw new Error("Cannot find module 'pdfjs-dist/package.json'");
    });
    vi.mocked(createRequire).mockReturnValueOnce(bundledRequire);

    const pages = await loader.loadPages(testFile);

    expect(resolve).toHaveBeenCalledWith('pdfjs-dist/package.json');
    expect(pages[0].metadata.error).toBeUndefined();
    expect(pages[0].pageContent).toContain('Pages');
  });

  it('keeps CJK text from predefined PDF character maps', async () => {
    const pages = await loader.loadPages(fixturePath('predefined-cmaps.pdf'));

    expect(pages[0].pageContent).toContain('中文');
    expect(pages[0].pageContent).toContain('日本語');
    expect(pages[0].pageContent).toContain('한국어');
    expect(pages[0].pageContent).toContain('Total 42');
  });

  it('should load pages correctly from a PDF file', async () => {
    const pages = await loader.loadPages(testFile);

    expect(pages.length).toBeGreaterThan(0);

    expect(pages).toMatchSnapshot();
  });

  it('should aggregate content correctly', async () => {
    const pages = await loader.loadPages(testFile);
    const content = await loader.aggregateContent(pages);
    // Default aggregation joins page contents with newlines
    expect(content).toMatchSnapshot();
  });

  it('should handle file read errors in loadPages', async () => {
    const pages = await loader.loadPages(nonExistentFile);
    expect(pages).toHaveLength(1); // Returns one page containing error info even on failure
    expect(pages[0].pageContent).toBe('');
    expect(pages[0].metadata.error).toContain('Failed to load or parse PDF file:');
  });

  it('should attach document metadata correctly', async () => {
    // First load pages to initialize pdfInstance, even though this method does not use them directly
    await loader.loadPages(testFile);
    const metadata = await loader.attachDocumentMetadata!(testFile);

    expect(metadata).toMatchSnapshot();
  });
});
