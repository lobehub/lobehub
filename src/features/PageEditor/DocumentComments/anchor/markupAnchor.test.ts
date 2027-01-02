import { describe, expect, it } from 'vitest';

import { locateAnchorAcrossMarkup } from './markupAnchor';

const source = `# Setup

This is **important** text, see [the guide](https://example.com/guide) first.

1. 打开**设备列表**页面
2. Run \`pnpm dev\`

<Callout type="info">
  Read this again.
</Callout>

\`\`\`bash
pnpm install
\`\`\`
`;
const rendered = `Setup
This is important text, see the guide first.
打开设备列表页面
Run pnpm dev
Read this again.
pnpm install
`;

/** Quote `quote` in `from`, find it in `to`, and return the text it lands on. */
const carry = (from: string, to: string, quote: string) => {
  const start = from.indexOf(quote);
  const end = start + quote.length;
  const match = locateAnchorAcrossMarkup(
    { segments: [], text: to },
    {
      end,
      prefix: from.slice(0, start).slice(-100),
      quote,
      start,
      suffix: from.slice(end, end + 100),
    },
  );
  return match && to.slice(match.start, match.end);
};

describe('locateAnchorAcrossMarkup', () => {
  it.each([
    ['**important** text', 'important text'],
    ['important', 'important'],
    ['see [the guide](https://example.com/guide) first', 'see the guide first'],
    ['the guide](https://exam', 'the guide'],
    ['1. 打开**设备列表**页面', '打开设备列表页面'],
    ['`pnpm dev`\n\n<Callout type="info">\n  Read this', 'pnpm dev\nRead this'],
    ['```bash\npnpm install\n```', 'pnpm install'],
  ])('finds the source %j in the rendered text', (quote, found) => {
    expect(carry(source, rendered, quote)).toBe(found);
  });

  it.each([
    ['important text', 'important** text'],
    ['see the guide first', 'see [the guide](https://example.com/guide) first'],
    ['设备列表页面\nRun', '设备列表**页面\n2. Run'],
  ])('finds the rendered %j in the source', (quote, found) => {
    expect(carry(rendered, source, quote)).toBe(found);
  });

  it('tells repeated text apart by what surrounds it', () => {
    const quote = '**it**';
    const from = `First ${quote} here. Second ${quote} there.`;
    const start = from.lastIndexOf(quote);
    const end = start + quote.length;
    const text = 'First it here. Second it there.';
    expect(
      locateAnchorAcrossMarkup(
        { segments: [], text },
        { end, prefix: from.slice(0, start), quote, start, suffix: from.slice(end) },
      )?.start,
    ).toBe(text.lastIndexOf('it'));
  });

  it.each([
    ['text that is gone', { end: 8, quote: '**gone**', start: 0 }],
    ['a quote without letters', { end: 2, quote: '**', start: 0 }],
    ['places nothing tells apart', { end: 6, quote: '**it**', start: 0 }],
  ])('gives up on %s', (_, anchor) => {
    expect(locateAnchorAcrossMarkup({ segments: [], text: 'it, it' }, anchor)).toBeNull();
  });
});
