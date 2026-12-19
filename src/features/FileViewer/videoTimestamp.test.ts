import { describe, expect, it } from 'vitest';

import { readVideoTimestamp } from './videoTimestamp';

describe('video citations', () => {
  it('preserves the label but prefers precise start metadata to the rounded text', () => {
    const text = '[01:02:03–01:02:30] Speech';
    expect(readVideoTimestamp(text, 3723.81)).toEqual({
      label: '01:02:03–01:02:30',
      startTime: 3723.81,
      text: 'Speech',
    });
    expect(readVideoTimestamp(text)?.startTime).toBe(3723);
  });

  it('ignores malformed times, reversed ranges and ordinary text', () => {
    for (const text of [
      '[00:75:00–00:76:00] Test',
      '[00:05:00–00:01:00] Backwards',
      'See [00:01:00–00:02:00]',
    ]) {
      expect(readVideoTimestamp(text)).toBeUndefined();
    }
  });
});
