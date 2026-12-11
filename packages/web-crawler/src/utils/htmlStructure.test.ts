import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';

import { exceedsParseBudget, MAX_PARSE_DEPTH, scanHtmlStructure } from './htmlStructure';

/** Depth of the tree happy-dom really builds, counted like the scan (`<html>` and `<body>` included). */
const happyDomDepth = (html: string) => {
  const window = new Window({
    settings: { disableJavaScriptFileLoading: true, enableJavaScriptEvaluation: false },
  });
  try {
    window.document.body.innerHTML = html;
    let max = 0;
    const stack: Array<[Element, number]> = [[window.document.body as unknown as Element, 0]];
    while (stack.length > 0) {
      const [node, depth] = stack.pop()!;
      max = Math.max(max, depth);
      for (const child of Array.from(node.children)) stack.push([child, depth + 1]);
    }
    return max;
  } finally {
    void window.happyDOM.close();
  }
};

describe('scanHtmlStructure', () => {
  it.each([
    ['unclosed <div>', '<div>x'.repeat(300)],
    ['unclosed <span>', '<span>x'.repeat(300)],
    ['unclosed <font>', '<font>x'.repeat(300)],
    ['<div/> (ignored in HTML)', '<div/>x'.repeat(300)],
    ['unclosed <p> (each closes the previous)', '<p>x'.repeat(300)],
    ['unclosed <li>', `<ul>${'<li>x'.repeat(300)}`],
    ['unclosed <a>', '<a href="#">x'.repeat(300)],
    ['unclosed <td>', `<table><tr>${'<td>x'.repeat(300)}`],
    ['<p> inside <span> inside <p>', '<div><p>a<span>b<p>c<div>d'.repeat(100)],
    [
      'void and SVG self-closing elements',
      `${'<br><img src="x"><svg><path d="M0"/></svg>'.repeat(100)}<div><div></div></div>`,
    ],
    ['balanced markup', '<div><section><article><p>a</p></article></section></div>'.repeat(50)],
  ])('matches the depth happy-dom builds for %s', (_, html) => {
    // The scan also counts `<html>` / `<body>` when the markup has them; this markup has none.
    expect(scanHtmlStructure(html).maxDepth).toBe(happyDomDepth(html));
  });

  it('skips script / style contents and comments', () => {
    const html = `<script>${'<div>'.repeat(500)}</script><style>${'<div>'.repeat(500)}</style><!--${'<div>'.repeat(500)}--><p>x</p>`;

    expect(scanHtmlStructure(html)).toEqual({ elementCount: 3, maxDepth: 1 });
  });

  it('ignores ">" inside quoted attribute values', () => {
    expect(scanHtmlStructure('<div title="a > b"><span data-x=\'>\'>x</span></div>')).toEqual({
      elementCount: 2,
      maxDepth: 2,
    });
  });

  it.each(['terms.html', 'yingchao.html'])('keeps the %s fixture within budget', (file) => {
    const html = readFileSync(path.join(__dirname, 'html', file), 'utf8');

    expect(exceedsParseBudget(scanHtmlStructure(html))).toBe(false);
  });

  it('flags nesting beyond the depth limit', () => {
    expect(exceedsParseBudget(scanHtmlStructure('<div>'.repeat(MAX_PARSE_DEPTH)))).toBe(false);
    expect(exceedsParseBudget(scanHtmlStructure('<div>'.repeat(MAX_PARSE_DEPTH + 1)))).toBe(true);
  });

  it.each([
    [
      '200,000 unclosed <div>',
      '<div>'.repeat(200_000),
      { elementCount: 200_000, maxDepth: 200_000 },
      true,
    ],
    // The first `<script>` runs to the end of the input as raw text.
    ['an unclosed <script>', '<script>'.repeat(130_000), { elementCount: 1, maxDepth: 0 }, false],
    [
      'an unterminated attribute value',
      '<a title="'.repeat(100_000),
      { elementCount: 0, maxDepth: 0 },
      false,
    ],
    [
      'end tags that close nothing',
      `${'<div>'.repeat(10_000)}${'</span>'.repeat(100_000)}`,
      { elementCount: 10_000, maxDepth: 10_000 },
      true,
    ],
  ])('measures 1 MB of %s', (_, html, expected, exceeds) => {
    const structure = scanHtmlStructure(html);

    expect(structure).toEqual(expected);
    expect(exceedsParseBudget(structure)).toBe(exceeds);
  });
});
