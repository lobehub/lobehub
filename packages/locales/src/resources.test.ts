import { describe, expect, it } from 'vitest';

import { matchLocale, normalizeLocale } from './resources';

describe('normalizeLocale', () => {
  it('normalizes Swedish locale tags', () => {
    expect(normalizeLocale('sv')).toBe('sv-SE');
    expect(normalizeLocale('sv-SE')).toBe('sv-SE');
  });

  it('should return "en-US" when locale is undefined', () => {
    expect(normalizeLocale()).toBe('en-US');
  });

  it('should return "zh-CN" when locale is "zh-CN"', () => {
    expect(normalizeLocale('zh-CN')).toBe('zh-CN');
  });

  it('should return "zh-CN" when locale is "zh"', () => {
    expect(normalizeLocale('zh')).toBe('zh-CN');
  });

  it('should return "de-DE" when locale is "de"', () => {
    expect(normalizeLocale('de')).toBe('de-DE');
  });

  it('should return "ru-RU" when locale is "ru"', () => {
    expect(normalizeLocale('ru')).toBe('ru-RU');
  });

  it('should return "ar" when locale is "ar-EG"', () => {
    expect(normalizeLocale('ar')).toBe('ar');
    expect(normalizeLocale('ar-EG')).toBe('ar');
  });

  it('should return "en-US" when locale is "en"', () => {
    expect(normalizeLocale('en')).toBe('en-US');
  });

  it('should return the input locale for other valid locales', () => {
    expect(normalizeLocale('fr-FR')).toBe('fr-FR');
    expect(normalizeLocale('ja-JP')).toBe('ja-JP');
    expect(normalizeLocale('ko-KR')).toBe('ko-KR');
    expect(normalizeLocale('pt-BR')).toBe('pt-BR');
    expect(normalizeLocale('tr-TR')).toBe('tr-TR');
    expect(normalizeLocale('vi-VN')).toBe('vi-VN');
    expect(normalizeLocale('zh-TW')).toBe('zh-TW');
  });

  it('should return the input locale for unknown locales', () => {
    expect(normalizeLocale('unknown')).toBe('en-US');
    expect(normalizeLocale('fr')).toBe('fr-FR');
  });
});

describe('matchLocale', () => {
  it('should return undefined when nothing is supported', () => {
    expect(matchLocale()).toBeUndefined();
    expect(matchLocale('unknown')).toBeUndefined();
    expect(matchLocale('en-GB')).toBeUndefined();
  });

  it('should return the matched locale', () => {
    expect(matchLocale('en')).toBe('en-US');
    expect(matchLocale('zh-Hant')).toBe('zh-TW');
    expect(matchLocale('ar-EG')).toBe('ar');
  });
});

describe('matchLocale case handling', () => {
  it('matches a tag whatever its case', () => {
    expect(matchLocale('zh-cn')).toBe('zh-CN');
    expect(matchLocale('PT-br')).toBe('pt-BR');
    expect(matchLocale('EN')).toBe('en-US');
  });
});
