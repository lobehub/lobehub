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

  it.each([
    ['an unterminated tag', '<div title="'.repeat(100_000)],
    ['an unclosed script', '<script>'.repeat(100_000)],
    ['an unclosed comment', '<!--'.repeat(100_000)],
  ])('keeps the text before %s and drops the rest', (_, tail) => {
    expect(htmlToPlainText(`<p>before</p>${tail}`)).toEqual({ content: 'before' });
  });

  it.each([
    ['<svg/>', '<svg viewBox="0 0 1 1"/>'],
    ['<math/>', '<math/>'],
    ['an <svg> that is never closed', '<svg><path d="M0 0">'],
  ])('keeps the text after %s', (_, foreign) => {
    const html = `<header>${foreign}</header><article><p>Article text.</p></article>`;

    expect(htmlToPlainText(html).content).toBe('Article text.');
  });

  it('skips the content of a closed <svg> / <math>', () => {
    const html = '<p>a</p><svg><text>icon label</text></svg><math><mi>x</mi></math><p>b</p>';

    expect(htmlToPlainText(html).content).toBe('a\n\nb');
  });
});
