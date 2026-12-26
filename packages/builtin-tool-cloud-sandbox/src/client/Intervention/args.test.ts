import { describe, expect, it } from 'vitest';

import { getWriteFilePreview, toArgList } from './args';

describe('getWriteFilePreview', () => {
  it('is empty while `content` has not streamed in yet or was omitted', () => {
    expect(getWriteFilePreview(undefined)).toBe('');
    expect(getWriteFilePreview(null)).toBe('');
  });

  it('is empty for a non-string `content`', () => {
    expect(getWriteFilePreview(42)).toBe('');
  });

  it('keeps short content as is', () => {
    expect(getWriteFilePreview('hello')).toBe('hello');
  });

  it('truncates content past 500 characters', () => {
    expect(getWriteFilePreview('x'.repeat(600))).toBe(`${'x'.repeat(500)}\n...(truncated)`);
  });
});

describe('toArgList', () => {
  it('is empty while the list has not streamed in yet', () => {
    expect(toArgList(undefined)).toEqual([]);
  });

  it('is empty for a value that is not a list', () => {
    expect(toArgList('a.txt' as any)).toEqual([]);
  });

  it('keeps a list as is', () => {
    const operations = [{ destination: '/b.txt', source: '/a.txt' }];
    expect(toArgList(operations)).toBe(operations);
  });
});
