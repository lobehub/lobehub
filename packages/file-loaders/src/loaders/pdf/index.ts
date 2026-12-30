import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import debug from 'debug';
import type { PDFPageProxy } from 'pdfjs-dist';
import type * as Pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';

import type { DocumentPage, FileLoaderInterface } from '../../types';
import { installDomMatrixPolyfill } from './domMatrix';
import { promptTemplate } from './prompt';

const log = debug('file-loaders:pdf');

type PdfjsModule = typeof Pdfjs;

let pdfjsPromise: Promise<PdfjsModule> | null = null;

/**
 * pdfjs-dist reads `globalThis.DOMMatrix` while its own module body evaluates, so
 * the polyfill has to land first. A static import would hoist above any setup
 * statement, hence the deferred import.
 */
const loadPdfjs = (): Promise<PdfjsModule> => {
  pdfjsPromise ??= (async () => {
    installDomMatrixPolyfill();

    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    // @ts-ignore
    await import('pdfjs-dist/legacy/build/pdf.worker.mjs');

    return pdfjs;
  })();

  return pdfjsPromise;
};

type CMapSource = string | URL;

const installedCMapDirectory = (from: CMapSource): string | undefined => {
  try {
    const manifest = createRequire(from).resolve('pdfjs-dist/package.json');
    return path.join(path.dirname(manifest), 'cmaps');
  } catch {
    return undefined;
  }
};

/**
 * Resolves PDF.js's predefined CMaps for the current runtime layout. Bundled
 * consumers (the worker, the CLI and the desktop app) copy `cmaps/` next to
 * the bundle that loads this reader. The source tree falls back to the maps of
 * the installed `pdfjs-dist` package.
 *
 * A bundle that did not ship the maps must still parse PDFs that do not name a
 * predefined CMap (Latin text, or a ToUnicode table): return `undefined`
 * instead of resolving `pdfjs-dist` unconditionally, which would throw
 * `MODULE_NOT_FOUND` in a bundle without `node_modules`.
 */
export const resolveCMapUrl = (
  from: CMapSource = import.meta.url,
  resolveInstalled: (from: CMapSource) => string | undefined = installedCMapDirectory,
): string | undefined => {
  const bundled = fileURLToPath(new URL('./cmaps/', from));
  let directory = existsSync(bundled) ? bundled : undefined;

  if (!directory) {
    try {
      directory = resolveInstalled(from);
    } catch {
      directory = undefined;
    }
  }

  if (!directory || !existsSync(directory)) return undefined;

  // pdf.js requires the factory URL to end with `/`. Normalize Windows
  // separators as well, since its Node reader accepts forward-slash paths.
  return `${directory.replaceAll('\\', '/').replace(/\/+$/, '')}/`;
};

/**
 * Loads PDF files page by page using the official pdfjs-dist library.
 */
export class PdfLoader implements FileLoaderInterface {
  private async openPdf(data: Uint8Array) {
    const { getDocument } = await loadPdfjs();
    const cMapUrl = resolveCMapUrl();

    return getDocument({
      cMapPacked: true,
      ...(cMapUrl ? { cMapUrl } : {}),
      data,
      useSystemFonts: true,
    }).promise;
  }

  async loadPagesFromBytes(data: Uint8Array): Promise<DocumentPage[]> {
    const pdf = await this.openPdf(data);
    try {
      const pages: DocumentPage[] = [];
      log(`Processing ${pdf.numPages} PDF pages`);

      for (let i = 1; i <= pdf.numPages; i += 1) {
        log(`Loading page ${i}/${pdf.numPages}`);
        const page: PDFPageProxy = await pdf.getPage(i);
        const content: TextContent = await page.getTextContent();
        log(`Page ${i} text content retrieved, items:`, content.items.length);

        // --- Revert to EXACT Simple Langchain PDFLoader Logic ---
        let lastY;
        const textItems = [];
        for (const item of content.items) {
          // Ensure 'str' exists and potentially filter empty strings if needed, though Langchain's snippet doesn't explicitly filter empties
          if ('str' in item) {
            if (lastY === item.transform[5] || !lastY) {
              // Exact check from Langchain
              textItems.push(item.str);
            } else {
              // Exact else from Langchain for Y change
              textItems.push(`\n${item.str}`);
            }
            // Update lastY, Langchain's snippet doesn't use destructuring here
            lastY = item.transform[5];
          }
        }

        const pageText = textItems.join(''); // Join with empty separator
        // --- End Revert to Simple Langchain Logic ---

        // Clean the final text (keep null character removal)
        const cleanedPageContent = pageText.replaceAll('\0', '');

        // Calculate stats based on the final content
        const pageLines = cleanedPageContent.split('\n');
        const lineCount = pageLines.length;
        const charCount = cleanedPageContent.length;
        log(`Page ${i} processed, lines: ${lineCount}, chars: ${charCount}`);

        pages.push({
          charCount,
          lineCount,
          metadata: { pageNumber: i },
          pageContent: cleanedPageContent,
        });

        // Clean up page resources
        log(`Cleaning up page ${i} resources`);
        page.cleanup();
      }

      return pages;
    } finally {
      await pdf.destroy();
    }
  }

  async loadPages(filePath: string): Promise<DocumentPage[]> {
    log('Starting to load PDF pages from:', filePath);
    try {
      return await this.loadPagesFromBytes(new Uint8Array(await readFile(filePath)));
    } catch (e) {
      const error = e as Error;
      log('Error encountered while loading PDF file');
      console.error(
        `Error loading PDF file ${filePath} using pdfjs-dist: ${error.message}`,
        error.stack,
      );
      const errorPage: DocumentPage = {
        charCount: 0,
        lineCount: 0,
        metadata: {
          error: `Failed to load or parse PDF file: ${error.message}`,
          filePath,
        },
        pageContent: '',
      };
      log('Created error page for failed PDF loading');
      return [errorPage];
    }
  }

  /**
   * Aggregates content from PDF pages.
   * Uses double newline as a separator.
   * @param pages Array of DocumentPage objects.
   * @returns Aggregated content as a string.
   */
  async aggregateContent(pages: DocumentPage[]): Promise<string> {
    log('Aggregating content from', pages.length, 'PDF pages');
    const validPages = pages.filter((page) => !page.metadata.error);
    log(
      `Found ${validPages.length} valid pages for aggregation (${pages.length - validPages.length} pages with errors filtered out)`,
    );

    const result = promptTemplate(validPages);
    log('PDF content aggregated successfully, length:', result.length);
    return result;
  }

  async attachDocumentMetadata(filePath: string): Promise<any> {
    log('Attaching document metadata for PDF:', filePath);
    const { version } = await loadPdfjs();
    const pdf = await this.openPdf(new Uint8Array(await readFile(filePath)));

    log('Getting PDF metadata');
    const pdfMetadata =
      (await pdf.getMetadata().catch((err) => {
        log('Error retrieving PDF metadata');
        console.error(`Error getting PDF metadata: ${err.message}`);
        return null;
      })) ?? null;

    const pdfInfo = pdfMetadata?.info ?? {};
    const metadata = pdfMetadata?.metadata ?? null;
    log('PDF metadata retrieved:', {
      hasInfo: !!Object.keys(pdfInfo).length,
      hasMetadata: !!metadata,
    });

    return {
      pdfInfo,
      // PDF info (Author, Title, etc.)
      pdfMetadata: metadata,
      // PDF metadata
      pdfVersion: version,
    };
  }
}
