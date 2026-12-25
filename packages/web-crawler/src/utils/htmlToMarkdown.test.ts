import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { FilterOptions } from '../type';
import { MAX_PARSE_DEPTH, MAX_PARSE_ELEMENTS } from './htmlStructure';
import { htmlToMarkdown } from './htmlToMarkdown';

interface TestItem {
  file: string;
  filterOptions?: FilterOptions;
  url: string;
}
const list: TestItem[] = [
  {
    file: 'terms.html',
    url: 'https://lobehub.com/terms',
  },
  {
    file: 'yingchao.html',
    url: 'https://www.qiumiwu.com/standings/yingchao',
    filterOptions: { pureText: true, enableReadability: false },
  },
];

describe('htmlToMarkdown', () => {
  it('extracts text without loading document subresources', async () => {
    const request = vi.spyOn(http, 'request').mockImplementation(() => {
      throw new Error('unexpected network request');
    });
    try {
      const parsed = htmlToMarkdown(
        '<article><p>Fixture article.</p></article><link rel="stylesheet" href="/theme.css"><iframe src="/frame"></iframe><script src="/script.js"></script>',
        { filterOptions: {}, url: 'http://fixture.invalid/' },
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(parsed.content).toContain('Fixture article.');
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
    }
  });

  list.forEach((item) => {
    it(`should transform ${item.file} to markdown`, () => {
      const html = readFileSync(path.join(__dirname, `./html/${item.file}`), { encoding: 'utf8' });

      const data = htmlToMarkdown(html, { url: item.url, filterOptions: item.filterOptions || {} });

      expect(data).toMatchSnapshot();
    }, 20000);
  });

  it('should truncate HTML exceeding 1 MB', () => {
    // Create HTML slightly over 1 MB
    const maxSize = 1024 * 1024;
    const largeContent = 'x'.repeat(maxSize + 1000);
    const html = `<html><body><p>${largeContent}</p></body></html>`;

    // Should not throw - the function handles large HTML by truncating
    const result = htmlToMarkdown(html, { url: 'https://example.com', filterOptions: {} });

    // Verify content was produced (truncated HTML is still parseable)
    expect(result).toBeDefined();
    expect(result.content).toBeDefined();
    // The output content should be smaller than the input due to truncation
    expect(result.content.length).toBeLessThan(html.length);
  }, 20000);

  it('should not crash on HTML with invalid CSS selectors ()', () => {
    // Regression: happy-dom throws TypeError on pages with CSS selectors it cannot parse.
    // htmlToMarkdown must not propagate this — it should fall back to raw HTML conversion.
    const html = `
      <html><head>
        <style>:is(.foo, :has(> .bar)) { color: red }</style>
      </head><body>
        <script type="application/ld+json">{"@type":"Article","name":"Test"}</script>
        <p>Valid content here</p>
      </body></html>`;

    const result = htmlToMarkdown(html, { url: 'https://example.com', filterOptions: {} });

    expect(result).toBeDefined();
    expect(result.content).toContain('Valid content');
  });

  it('should not crash on HTML with external stylesheet links ()', () => {
    // Regression: happy-dom's HTMLLinkElement.#loadStyleSheet can crash on CSS parsing.
    // disableCSSFileLoading should prevent this path entirely.
    const html = `
      <html><head>
        <link rel="stylesheet" href="https://example.com/styles.css">
      </head><body>
        <p>Content with external CSS</p>
      </body></html>`;

    const result = htmlToMarkdown(html, { url: 'https://example.com', filterOptions: {} });

    expect(result).toBeDefined();
    expect(result.content).toContain('Content with external CSS');
  });

  it('should not truncate HTML under 1 MB', () => {
    const html = '<html><body><p>Small content</p></body></html>';

    const result = htmlToMarkdown(html, { url: 'https://example.com', filterOptions: {} });

    expect(result).toBeDefined();
    expect(result.content).toContain('Small content');
  });

  describe('structurally pathological pages', () => {
    // Unclosed tags nest one level each: 1,000 of them took Readability tens of seconds, and
    // the cost grows roughly with the cube of the depth.
    // `<strong>` tells the paths apart: node-html-markdown renders it as `**`, plain text drops it.
    it('reduces deeply nested unclosed tags to plain text', () => {
      const html = `<html><head><title>Deep &amp; nested</title></head><body>${'<div><span>level text '.repeat(1000)}<strong>end</strong></body></html>`;

      const result = htmlToMarkdown(html, { url: 'https://example.com', filterOptions: {} });

      expect(result.content.endsWith('level text end')).toBe(true);
      expect(result.title).toBe('Deep & nested');
      expect(result.content.startsWith('level text')).toBe(true);
      expect(result.content.split('level text')).toHaveLength(1001);
      expect(result.length).toBe(result.content.length);
    });

    it('keeps markup just within the depth limit on the full pipeline', () => {
      // `<html>`, `<body>`, `<p>` and `<strong>` take four levels.
      const html = `<html><body>${'<div>'.repeat(MAX_PARSE_DEPTH - 4)}<p>Inner <strong>bold</strong> text</p></body></html>`;

      const result = htmlToMarkdown(html, { url: 'https://example.com', filterOptions: {} });

      // Only node-html-markdown renders `<strong>` as `**`.
      expect(result.content).toContain('**bold**');
    }, 20_000);

    it('keeps the article after a self-closed <svg/> when reducing to plain text', () => {
      const html = `<html><body><header><svg viewBox="0 0 1 1"/></header><article><p>Readable article text.</p></article>${'<div></div>'.repeat(MAX_PARSE_ELEMENTS + 1)}</body></html>`;

      const result = htmlToMarkdown(html, { url: 'https://example.com', filterOptions: {} });

      expect(result.content).toBe('Readable article text.');
    });

    it('reduces pages with too many elements to plain text', () => {
      const html = `<html><body>${'<p>row</p>'.repeat(MAX_PARSE_ELEMENTS)}<strong>end</strong></body></html>`;

      const result = htmlToMarkdown(html, { url: 'https://example.com', filterOptions: {} });

      expect(result.content.split('row')).toHaveLength(MAX_PARSE_ELEMENTS + 1);
      expect(result.content.endsWith('row\nend')).toBe(true);
      expect(result.content).not.toContain('<p>');
    });
  });
});
