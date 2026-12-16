import { describe, expect, it } from 'vitest';

import { isPunctuationOnlyEdit, shouldPolishDictation } from './polish';

describe('dictation polish guards', () => {
  it('only polishes transcripts split into several sentences', () => {
    expect(shouldPolishDictation('我想一下。')).toBe(false);
    expect(shouldPolishDictation('我想。然后这个。功能。')).toBe(true);
    expect(shouldPolishDictation('First. Then this.')).toBe(true);
  });

  it('accepts moved punctuation and rejects any change to the words', () => {
    const original = '我觉得这个功能。可以先做。时长那部分。';

    expect(isPunctuationOnlyEdit(original, '我觉得这个功能可以先做，时长那部分。')).toBe(true);
    expect(isPunctuationOnlyEdit(original, '我认为这个功能可以先做，时长那部分。')).toBe(false);
    expect(isPunctuationOnlyEdit(original, '我觉得这个功能可以先做。')).toBe(false);
    expect(isPunctuationOnlyEdit(original, '')).toBe(false);
    expect(isPunctuationOnlyEdit('so. we ship it.', 'So we ship it.')).toBe(false);
    expect(isPunctuationOnlyEdit('so. we ship it.', 'so, we ship it.')).toBe(true);
  });
});
