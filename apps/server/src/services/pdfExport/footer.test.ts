import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';

import { markdownToPdf } from './markdownToPdf';

const font = readFileSync(
  createRequire(import.meta.url).resolve('pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'),
);

describe('PDF page numbers', () => {
  it('keeps wrapped text above a centered footer on every page', async () => {
    const content = 'Body text that wraps across pages. '.repeat(500);
    const pdf = await markdownToPdf({ content, font });
    const document = await getDocument({ data: new Uint8Array(pdf) }).promise;
    try {
      expect(document.numPages).toBeGreaterThan(1);
      for (let n = 1; n <= document.numPages; n++) {
        const page = await document.getPage(n);
        const { items } = await page.getTextContent();
        const lines = items.filter((item) => 'str' in item).filter((line) => line.str.trim());
        const footers = lines.filter((line) => line.str.startsWith('Page '));
        const body = lines.filter((line) => !line.str.startsWith('Page '));

        expect(body.length).toBeGreaterThan(0);
        expect(footers).toHaveLength(1);
        const [footer] = footers;
        expect(footer.str).toBe(`Page ${n} of ${document.numPages}`);
        expect(footer.transform[4] + footer.width / 2).toBeCloseTo(page.view[2] / 2, 0);
        // PDF coordinates are measured up from the bottom of the page.
        expect(footer.transform[5]).toBeGreaterThan(footer.height);
        expect(Math.min(...body.map((line) => line.transform[5]))).toBeGreaterThan(
          footer.transform[5] + footer.height,
        );
      }
    } finally {
      await document.destroy();
    }
  });
});
