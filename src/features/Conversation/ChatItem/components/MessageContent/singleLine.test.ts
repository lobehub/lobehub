import { describe, expect, it } from 'vitest';

import { isSingleLineContent } from './singleLine';

describe('isSingleLineContent', () => {
  it('treats one line of text as single line', () => {
    expect(isSingleLineContent({ contentHeight: 24, fontSize: 14 })).toBe(true);
    expect(isSingleLineContent({ contentHeight: 23, fontSize: 13 })).toBe(true);
  });

  it('treats two lines as multi line', () => {
    expect(isSingleLineContent({ contentHeight: 48, fontSize: 14 })).toBe(false);
    expect(isSingleLineContent({ contentHeight: 44, fontSize: 13 })).toBe(false);
  });

  it('treats an image or a file card as multi line', () => {
    expect(isSingleLineContent({ contentHeight: 180, fontSize: 14 })).toBe(false);
  });

  it('does not decide before the bubble has been laid out', () => {
    expect(isSingleLineContent({ contentHeight: 0, fontSize: 14 })).toBe(false);
    expect(isSingleLineContent({ contentHeight: 24, fontSize: 0 })).toBe(false);
  });
});
