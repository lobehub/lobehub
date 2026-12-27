import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';

import { remarkA2uiFence } from './remarkA2uiFence';

const blocksOf = (markdown: string) => {
  const processor = unified().use(remarkParse).use(remarkA2uiFence);
  const tree = processor.runSync(processor.parse(markdown)) as any;
  return tree.children.filter((node: any) => node.type === 'lobeA2uiBlock');
};

const body = '[{"id":"root","component":"Text","text":"hi"}]';

describe('remarkA2uiFence', () => {
  it.each(['card', 'floor', 'flat'])('carries the %s variant from the info string', (variant) => {
    const [block] = blocksOf(`\`\`\`a2ui ${variant}\n${body}\n\`\`\``);

    expect(block.data.hProperties).toMatchObject({ variant });
    expect(block.data.hChildren).toEqual([{ type: 'text', value: body }]);
  });

  it('draws flat when the info string names no variant', () => {
    const [block] = blocksOf(`\`\`\`a2ui\n${body}\n\`\`\``);

    expect(block.data.hProperties).toMatchObject({ variant: 'flat' });
  });

  it('draws flat for a variant it does not know', () => {
    const [block] = blocksOf(`\`\`\`a2ui dashboard\n${body}\n\`\`\``);

    expect(block.data.hProperties).toMatchObject({ variant: 'flat' });
  });

  it('reads the first word of the info string only', () => {
    const [block] = blocksOf(`\`\`\`a2ui  Card title="x"\n${body}\n\`\`\``);

    expect(block.data.hProperties).toMatchObject({ variant: 'card' });
  });

  it('numbers each a2ui fence in the order it appears, skipping other code', () => {
    const blocks = blocksOf(
      [
        `\`\`\`a2ui\n${body}\n\`\`\``,
        '```ts\nconst a = 1;\n```',
        `\`\`\`a2ui floor\n${body}\n\`\`\``,
      ].join('\n\n'),
    );

    expect(blocks.map((block: any) => block.data.hProperties.index)).toEqual([0, 1]);
  });
});
