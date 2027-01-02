import { describe, expect, it } from 'vitest';

import { decisionLayout } from './decisionLayout';

describe('decisionLayout', () => {
  it('keeps a short title large', () => {
    expect(decisionLayout('登录？', 240, 120)).toEqual({ fontSize: 36, lines: 2 });
  });

  it('wraps a longer title instead of shrinking it onto one line', () => {
    const { fontSize, lines } = decisionLayout('这台手机第一次登录？', 200, 96);
    expect(lines).toBe(2);
    expect(fontSize).toBeGreaterThanOrEqual(28);
  });

  it('leaves slack on a line that would otherwise be filled exactly', () => {
    const { fontSize } = decisionLayout('这台手机第一次登录？', 200, 96);
    expect(fontSize * 5).toBeLessThan(160);
  });

  it('counts closing punctuation with the character before it', () => {
    // Five characters fill the first line, so the mark takes the fifth one down with it.
    expect(decisionLayout('一二三四五？', 200, 56).fontSize).toBe(
      decisionLayout('一二三四五六', 200, 56).fontSize,
    );
  });

  it('breaks Latin titles between words only', () => {
    const { fontSize } = decisionLayout('Authentication expired?', 200, 96);
    expect('Authentication'.length * 0.55 * fontSize).toBeLessThanOrEqual(160);
  });

  it('clamps a title that cannot fit at the smallest size', () => {
    expect(decisionLayout('很长的判断条件'.repeat(20), 200, 96)).toEqual({
      fontSize: 16,
      lines: 4,
    });
  });
});
