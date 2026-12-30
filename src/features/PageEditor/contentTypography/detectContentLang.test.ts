import { describe, expect, it } from 'vitest';

import { detectContentLang } from './detectContentLang';

describe('detectContentLang', () => {
  it('reads Chinese prose with English terms in it as Chinese', () => {
    expect(
      detectContentLang(
        '在 React 19 里用 useState 管理状态，单页上限是 512 KiB，超过后不能再变大。',
        'en-US',
      ),
    ).toBe('zh-CN');
  });

  it("keeps the reader's Chinese variant when the interface is Chinese", () => {
    expect(detectContentLang('這是一段繁體中文的內容，用來測試語言判斷。', 'zh-TW')).toBe('zh-TW');
  });

  it('reads English with a few Chinese words as English, whatever the interface language', () => {
    const text =
      'The page editor stores long bodies in object storage and keeps the room small. ' +
      'Typography matters for readability, so headings, lists and tables share one scale (排版).';
    expect(detectContentLang(text, 'zh-CN')).toBe('en');
    expect(detectContentLang(text, 'en-GB')).toBe('en-GB');
  });

  it('tells Japanese and Korean apart from Chinese', () => {
    expect(detectContentLang('これは日本語の文章です。漢字も含まれています。', 'en-US')).toBe('ja');
    expect(detectContentLang('이것은 한국어 문서입니다. 레이아웃을 확인합니다.', 'en-US')).toBe(
      'ko',
    );
  });

  it('has no opinion on a page without letters', () => {
    expect(detectContentLang('', 'zh-CN')).toBeUndefined();
    expect(detectContentLang('1234 — 5678', 'en-US')).toBeUndefined();
  });

  it('only reads the start of a long page', () => {
    const text = '中文开头的长文档。'.repeat(500) + 'English tail. '.repeat(5000);
    expect(detectContentLang(text, 'en-US')).toBe('zh-CN');
  });
});
