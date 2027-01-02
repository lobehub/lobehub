import { describe, expect, it } from 'vitest';

import { parseSortNumber } from './parseSortNumber';

describe('parseSortNumber', () => {
  it('parses plain numbers and numeric strings', () => {
    expect(parseSortNumber(3.14)).toBe(3.14);
    expect(parseSortNumber('3.14')).toBe(3.14);
    expect(parseSortNumber('-2.5e2')).toBe(-250);
    expect(parseSortNumber(' 42 ')).toBe(42);
  });

  it('parses common grouping separators', () => {
    expect(parseSortNumber('1,234.50')).toBe(1234.5);
    expect(parseSortNumber('12,000.00')).toBe(12000);
    expect(parseSortNumber('2.480,00')).toBe(2480);
    expect(parseSortNumber('1 234')).toBe(1234);
    expect(parseSortNumber('1_234')).toBe(1234);
  });

  it('rejects partial reads, trailing text and numeric NaN', () => {
    for (const bad of ['invalid', '€12', '12abc', '3.14 USD', '1,23', '1,2345', '1,234,56']) {
      expect(() => parseSortNumber(bad)).toThrow(`Invalid number: ${bad}`);
    }
    expect(() => parseSortNumber(NaN)).toThrow('Invalid number: NaN');
  });

  it('rejects long malformed input without quadratic backtracking', () => {
    const bad = '0'.repeat(50_000) + 'x';
    const start = performance.now();
    expect(() => parseSortNumber(bad)).toThrow();
    expect(performance.now() - start).toBeLessThan(100);
  });
});
