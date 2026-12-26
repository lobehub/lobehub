import { describe, expect, it } from 'vitest';

import { buildMessageSearchSnippet, formatSearchResultDate } from './messageSnippet';

describe('buildMessageSearchSnippet', () => {
  it('centers the snippet around a match buried past character 200', () => {
    const prefix = 'Introductory context filler words '.repeat(8);
    const body = `${prefix}we found the critical openssl advisory in step two and scheduled the patch immediately.`;
    const snippet = buildMessageSearchSnippet(body, 'openssl advisory', 120);

    expect(snippet).toContain('openssl advisory');
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(124);
  });

  it('strips markdown formatting before slicing', () => {
    const body = '## Summary\n\nPlease review **security advisory** [here](https://example.com).';
    const snippet = buildMessageSearchSnippet(body, 'security advisory');

    expect(snippet).not.toContain('**');
    expect(snippet).not.toContain('##');
    expect(snippet).toContain('security advisory');
  });

  it('falls back to the leading slice when no literal term matches', () => {
    const body = 'word '.repeat(60);
    const snippet = buildMessageSearchSnippet(body, 'nonexistent', 80);

    expect(snippet.startsWith('…')).toBe(false);
    expect(snippet.endsWith('…')).toBe(true);
  });
});

describe('formatSearchResultDate', () => {
  const now = new Date('2026-12-24T15:00:00');

  it('formats same-day timestamps as HH:mm', () => {
    expect(formatSearchResultDate(new Date('2026-12-24T09:05:00'), now)).toBe('09:05');
  });

  it('formats same-year dates without the year', () => {
    expect(formatSearchResultDate(new Date('2026-11-03T09:05:00'), now)).toBe('Nov 3');
  });

  it('includes the year for older dates', () => {
    expect(formatSearchResultDate(new Date('2025-11-03T09:05:00'), now)).toBe('Nov 3, 2025');
  });
});
