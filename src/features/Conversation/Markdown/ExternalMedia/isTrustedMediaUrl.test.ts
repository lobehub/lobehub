import { describe, expect, it } from 'vitest';

import { isTrustedMediaUrl, parseSrcSet } from './isTrustedMediaUrl';

const sources = {
  baseUrl: 'https://app.example.com/agent/abc',
  prefixes: ['https://files.example.com/', 'https://lobe.s3.example.com/'],
};

describe('isTrustedMediaUrl', () => {
  it.each([
    ['/f/file-id'],
    ['f/file-id'],
    ['https://app.example.com/f/file-id'],
    ['https://files.example.com/images/a.png'],
    ['https://lobe.s3.example.com/files/a.png?X-Amz-Signature=1'],
    ['data:image/png;base64,AAAA'],
    ['blob:https://app.example.com/1234'],
    [''],
    [undefined],
  ])('loads %s right away', (src) => {
    expect(isTrustedMediaUrl(src, sources)).toBe(true);
  });

  it.each([
    ['https://collector.example.net/pixel.png?d=secret'],
    ['//collector.example.net/pixel.png'],
    ['http://app.example.com/f/file-id'],
    ['https://files.example.com.evil.net/a.png'],
    ['https://other.s3.example.com/a.png'],
    ['https://files.example.com@evil.net/a.png'],
  ])('holds back %s', (src) => {
    expect(isTrustedMediaUrl(src, sources)).toBe(false);
  });

  it('holds back an address that does not parse', () => {
    expect(isTrustedMediaUrl('https://[bad', sources)).toBe(false);
  });
});

describe('parseSrcSet', () => {
  it('returns every candidate address', () => {
    expect(parseSrcSet('a.png 1x, https://x.example/b.png 2x')).toEqual([
      'a.png',
      'https://x.example/b.png',
    ]);
  });

  it('returns nothing for a missing value', () => {
    expect(parseSrcSet(undefined)).toEqual([]);
  });
});
