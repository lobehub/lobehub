import { describe, expect, it } from 'vitest';

import {
  AgentChatConfigSchema,
  splitWorkingStatusTexts,
  WORKING_STATUS_TEXT_MAX_LENGTH,
  WORKING_STATUS_TEXTS_MAX,
} from './chatConfig';

describe('splitWorkingStatusTexts', () => {
  it('splits on either bar and drops blanks and repeats', () => {
    expect(splitWorkingStatusTexts(' 写稿中 |翻资料｜｜ 写稿中 |')).toEqual(['写稿中', '翻资料']);
    expect(splitWorkingStatusTexts('写稿中')).toEqual(['写稿中']);
  });

  it('does not count repeats toward the most texts', () => {
    expect(splitWorkingStatusTexts(`${'写稿中|'.repeat(WORKING_STATUS_TEXTS_MAX)}翻资料`)).toEqual([
      '写稿中',
      '翻资料',
    ]);
  });

  it('keeps a slash inside its text', () => {
    expect(splitWorkingStatusTexts('A/B 测试中')).toEqual(['A/B 测试中']);
  });

  it('has none for an empty value', () => {
    expect(splitWorkingStatusTexts(' | ')).toEqual([]);
    expect(splitWorkingStatusTexts(null)).toEqual([]);
  });

  it('bounds each text and their number, and what it leaves can be saved', () => {
    const texts = splitWorkingStatusTexts(
      Array.from({ length: 12 }, (_, i) => String.fromCodePoint(97 + i).repeat(30)).join('|'),
    );

    expect(texts).toHaveLength(WORKING_STATUS_TEXTS_MAX);
    expect(texts.every((text) => text.length === WORKING_STATUS_TEXT_MAX_LENGTH)).toBe(true);
    expect(
      AgentChatConfigSchema.partial().safeParse({ workingStatusText: texts.join(' | ') }).success,
    ).toBe(true);
  });
});
