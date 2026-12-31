import { describe, expect, it } from 'vitest';

import { diffText, toOneLine } from './textDiff';

describe('diffText', () => {
  it('shows only what changed in a long list', () => {
    const items = Array.from(
      { length: 12 },
      (_, i) => `- 第 ${i + 1} 条：每个价格都要有来源和日期`,
    );
    const after = items.with(5, '- 第 6 条：每个价格都要有两个来源和日期');
    const parts = diffText(items.join('\n'), after.join('\n'))!;
    expect(
      parts
        .filter((part) => part.type === 'added')
        .map((part) => part.text)
        .join(''),
    ).toContain('两');
    const shown = parts.map((part) => part.text).join('');
    expect(shown.startsWith('- 第 6 条')).toBe(true);
    expect(shown).not.toContain('第 5 条');
    expect(shown).not.toContain('第 7 条');
  });

  it('gives up on a text that was rewritten', () => {
    expect(diffText('每个价格都有来源', 'The tone is friendly and short')).toBeUndefined();
  });
});

describe('toOneLine', () => {
  it('drops the list marks', () => {
    expect(toOneLine('- 有来源\n- 不超过 800 字\n\n1. 语气自然')).toBe(
      '有来源 · 不超过 800 字 · 语气自然',
    );
  });
});
