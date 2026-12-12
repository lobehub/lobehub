import { describe, expect, it } from 'vitest';

import { canvasLocale } from './locale';

describe('canvasLocale', () => {
  it.each([
    ['zh-CN', 'zh-CN'],
    ['zh', 'zh-CN'],
    ['ZH-hans', 'zh-CN'],
    ['en-US', 'en'],
    ['ja', 'en'],
    ['', 'en'],
  ])('page lang %s uses %s', (lang, want) => {
    expect(canvasLocale(lang)).toBe(want);
  });
});
