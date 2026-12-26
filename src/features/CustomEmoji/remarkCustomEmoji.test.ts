import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { describe, expect, it } from 'vitest';

import { CUSTOM_EMOJI_TAG, remarkCustomEmoji } from './remarkCustomEmoji';

const FANLI = '<:fanli:emj_B4swMBuFXVeY>';
const ZUIYING = '<:嘴硬:emj_hL5dDDFYCVjE>';

const parse = (markdown: string) => {
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkCustomEmoji);
  const tree = processor.runSync(processor.parse(markdown));
  const emojis: any[] = [];
  const texts: string[] = [];
  visit(tree as any, (node: any) => {
    if (node.type === 'customEmoji') emojis.push(node.data);
    if (node.type === 'text') texts.push(node.value);
  });
  return { emojis, texts, tree };
};

describe('remarkCustomEmoji', () => {
  it('turns every token in a sentence into an inline emoji and keeps the text around it', () => {
    const { emojis, texts } = parse(`表情包：${FANLI} 找反例、${ZUIYING} 嘴硬脸红。`);

    expect(emojis).toEqual([
      {
        hName: CUSTOM_EMOJI_TAG,
        hProperties: { emojiId: 'emj_B4swMBuFXVeY', name: 'fanli' },
      },
      { hName: CUSTOM_EMOJI_TAG, hProperties: { emojiId: 'emj_hL5dDDFYCVjE', name: '嘴硬' } },
    ]);
    expect(texts).toEqual(['表情包：', ' 找反例、', ' 嘴硬脸红。']);
  });

  it('reads tokens inside lists, bold text and table cells', () => {
    expect(parse(`- ${FANLI} a\n- **${ZUIYING}**`).emojis).toHaveLength(2);
    expect(parse(`| a | b |\n| - | - |\n| ${FANLI} | ${ZUIYING} |`).emojis).toHaveLength(2);
  });

  it('shows a paragraph of only emojis large, and a single one larger', () => {
    const sizes = (markdown: string) =>
      parse(markdown).emojis.map(({ hProperties }) => hProperties.size);

    expect(sizes(FANLI)).toEqual(['single']);
    expect(sizes(`${FANLI} ${ZUIYING}`)).toEqual(['large', 'large']);
    expect(sizes(`好 ${FANLI}`)).toEqual([undefined]);
  });

  it('leaves code and other text alone', () => {
    for (const markdown of [
      `\`${FANLI}\``,
      `\`\`\`\n${FANLI}\n\`\`\``,
      '<:fanli:emj_short> done',
      'a <: b :> c',
      'ratio 1:2:',
    ])
      expect(parse(markdown).emojis).toEqual([]);
  });

  it('names an emoji whose token is still being written instead of showing its raw id', () => {
    for (const tail of ['', 'em', 'emj_', 'emj_B4sw', 'emj_B4swMBuFXVeY'])
      expect(parse(`看 <:fanli:${tail}`).emojis).toEqual([
        { hName: CUSTOM_EMOJI_TAG, hProperties: { emojiId: undefined, name: 'fanli' } },
      ]);
  });
});
