import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { inlineMarkdown, inlinePlainText, safeHttps } from './inlineMarkdown';

type Element = ReactElement<{ children: string; href?: string; target?: string }>;

describe('inlineMarkdown', () => {
  it('returns text without Markdown unchanged', () => {
    expect(inlineMarkdown('next week')).toBe('next week');
    expect(inlineMarkdown('file_name_v2 * 3')).toBe('file_name_v2 * 3');
  });

  it('turns every https Markdown link in the text into an anchor', () => {
    const nodes = inlineMarkdown(
      '[#18352](https://github.com/lobehub/lobehub/pull/18352) / [#18353](https://github.com/lobehub/lobehub/pull/18353)',
    ) as (Element | string)[];
    const links = nodes.filter((node): node is Element => typeof node !== 'string');
    expect(links.map((link) => [link.type, link.props.children, link.props.href])).toEqual([
      ['a', '#18352', 'https://github.com/lobehub/lobehub/pull/18352'],
      ['a', '#18353', 'https://github.com/lobehub/lobehub/pull/18353'],
    ]);
    expect(links[0].props.target).toBe('_blank');
    expect(nodes).toContain(' / ');
  });

  it('reads code, bold and strike, and leaves non-https links as text', () => {
    const nodes = inlineMarkdown('`a.ts` **b** ~~c~~ [d](http://x.com)') as (Element | string)[];
    const marks = nodes.filter((node): node is Element => typeof node !== 'string');
    expect(marks.map((node) => [node.type, node.props.children])).toEqual([
      ['code', 'a.ts'],
      ['strong', 'b'],
      ['del', 'c'],
    ]);
    expect(nodes.at(-1)).toBe(' [d](http://x.com)');
  });
});

describe('inlinePlainText', () => {
  it('drops the Markdown punctuation a reader does not see', () => {
    expect(inlinePlainText('[#16642](https://github.com/lobehub/lobehub/pull/16642)')).toBe(
      '#16642',
    );
    expect(inlinePlainText('`a.ts` **b** ~~c~~')).toBe('a.ts b c');
  });
});

describe('safeHttps', () => {
  it('accepts only https URLs', () => {
    expect(safeHttps(' https://lobehub.com/a ')).toBe('https://lobehub.com/a');
    expect(safeHttps('javascript:alert(1)')).toBeUndefined();
    expect(safeHttps('http://lobehub.com')).toBeUndefined();
    expect(safeHttps(42)).toBeUndefined();
  });
});
