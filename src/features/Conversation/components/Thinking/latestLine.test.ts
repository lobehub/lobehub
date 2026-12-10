import { describe, expect, it } from 'vitest';

import { getLatestReasoningLine } from './latestLine';

describe('getLatestReasoningLine', () => {
  it.each([
    ['empty content', '', ''],
    ['only whitespace', '  \n\n ', ''],
    [
      'the last finished CJK sentence, not the one still streaming',
      '先看 P2WSH 的结构。公钥藏在 witness script 里，只有花费时才出现。所以在花费之前攻',
      '公钥藏在 witness script 里，只有花费时才出现。',
    ],
    [
      'the last finished Latin sentence',
      'The user asks about P2WSH. Hashes hide the key until spend. Next I will',
      'Hashes hide the key until spend.',
    ],
    [
      'a paragraph ended by a blank line counts as finished',
      '回答结构：先结论后例外\n\n先给结论，再讲例',
      '回答结构：先结论后例外',
    ],
    [
      'the latest paragraph when several are finished',
      '第一段说的是哈希。\n\n第二段说的是地址复用。\n\n',
      '第二段说的是地址复用。',
    ],
    ['nothing finished yet', '用户在追问 P2WSH 地址在花费之前', ''],
    [
      'the tail of a finished paragraph',
      '先看结构。最后再对比 Taproot 的 key path\n\n然后',
      '最后再对比 Taproot 的 key path',
    ],
    [
      'markdown emphasis stripped',
      '先确认 **P2WSH** 的锁定脚本。然后',
      '先确认 P2WSH 的锁定脚本。',
    ],
  ])('%s', (_name, input, want) => {
    expect(getLatestReasoningLine(input)).toBe(want);
  });

  it('truncates a very long sentence', () => {
    const long = `${'很长的推理'.repeat(40)}。`;
    const line = getLatestReasoningLine(long);
    expect(line.length).toBeLessThan(long.length / 1.5);
    expect(line).toMatch(/(…|\.{3})$/);
  });
});
