import { describe, expect, it } from 'vitest';

import { htmlToPlainText } from './htmlToPlainText';

describe('htmlToPlainText', () => {
  it('keeps text, breaks lines at block elements and drops markup', () => {
    const html =
      '<html><head><title> My &amp; Page </title><style>p{color:red}</style></head><body>' +
      '<h1>Heading</h1><p>First <b>bold</b> paragraph</p><ul><li>one<li>two</ul>' +
      '<script>var x = "<p>not text</p>";</script><noscript>enable js</noscript>' +
      '<!-- <p>comment</p> --><div>a &lt; b &#38; c &#x263A;&nbsp;d</div></body></html>';

    expect(htmlToPlainText(html)).toEqual({
      content: 'Heading\n\nFirst bold paragraph\n\none\ntwo\n\na < b & c ☺ d',
      title: 'My & Page',
    });
  });

  it('keeps a stray "<" in text', () => {
    expect(htmlToPlainText('<p>1 < 2 and 3 <4</p>').content).toBe('1 < 2 and 3 <4');
  });

  it('omits the title when the page has none', () => {
    expect(htmlToPlainText('<p>text</p>')).toEqual({ content: 'text' });
  });

  it('handles unterminated tags, scripts and comments without hanging', () => {
    const inputs = [
      '<div title="'.repeat(100_000),
      '<script>'.repeat(100_000),
      '<!--'.repeat(100_000),
    ];

    for (const html of inputs) {
      const start = performance.now();
      htmlToPlainText(html);
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });
});
