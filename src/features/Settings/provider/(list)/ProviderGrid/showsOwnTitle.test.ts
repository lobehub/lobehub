import { describe, expect, it } from 'vitest';

import { sharesVendorMark, showsOwnTitle } from './showsOwnTitle';

describe('showsOwnTitle', () => {
  // The reported bug: the provider menu read "Tellhow AI" while the card
  // rendered only a grey fallback glyph and the description — no name at all.
  it('names a builtin provider that ships its own logo', () => {
    expect(showsOwnTitle('tellhow', 'builtin', '/avatars/tellhow-ai.png')).toBe(true);
  });

  it('keeps the vendor wordmark for a builtin provider without a logo', () => {
    expect(showsOwnTitle('openai', 'builtin')).toBe(false);
    expect(showsOwnTitle('deepseek', 'builtin', undefined)).toBe(false);
  });

  it('names every custom provider', () => {
    expect(showsOwnTitle('custom-1', 'custom')).toBe(true);
  });

  // `''` is a real value from a half-configured custom provider; it must not be
  // read as "has a logo".
  it('treats an empty logo string as no logo', () => {
    expect(showsOwnTitle('openai', 'builtin', '')).toBe(false);
  });
});

describe('sharesVendorMark', () => {
  it('names providers whose vendor mark would mislead', () => {
    expect(sharesVendorMark('chatgpt')).toBe(true);
    expect(sharesVendorMark('doubaospeech')).toBe(true);
  });

  it('leaves other providers on the vendor wordmark', () => {
    expect(sharesVendorMark('openai')).toBe(false);
    expect(sharesVendorMark('tellhow')).toBe(false);
  });

  it('names a builtin provider that borrows a vendor mark, even without a logo', () => {
    expect(showsOwnTitle('chatgpt', 'builtin')).toBe(true);
  });
});
