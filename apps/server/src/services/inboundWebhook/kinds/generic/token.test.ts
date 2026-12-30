import { describe, expect, it } from 'vitest';

import {
  generateWebhookToken,
  genericWebhookEndpoint,
  presentedToken,
  tokenMatches,
} from './token';

describe('generic webhook tokens', () => {
  it('generates URL-safe tokens with 256 bits of randomness', () => {
    const token = generateWebhookToken();
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(generateWebhookToken()).not.toBe(token);
  });

  const presented = (authorization?: string, query?: string) =>
    presentedToken({
      headers: new Headers(authorization ? { authorization } : {}),
      query: query === undefined ? undefined : new URLSearchParams(query),
    });

  it('reads the key from a Bearer header', () => {
    expect(presented('Bearer from-header')).toBe('from-header');
    expect(presented()).toBeUndefined();
    expect(presented('Basic abc')).toBeUndefined();
  });

  it('falls back to ?key= when no Bearer header is sent', () => {
    expect(presented(undefined, 'key=from-query')).toBe('from-query');
    expect(presented(undefined, 'thread=t-1&key=from-query')).toBe('from-query');
    // A header that is not a Bearer key is not a key at all, so the query still counts.
    expect(presented('Basic abc', 'key=from-query')).toBe('from-query');
  });

  it('reads only the header when one is sent, even with a ?key= beside it', () => {
    expect(presented('Bearer from-header', 'key=other')).toBe('from-header');
    expect(presented('Bearer from-header', 'thread=t-1')).toBe('from-header');
  });

  it('treats an empty ?key= as no key', () => {
    expect(presented(undefined, 'key=')).toBeUndefined();
    expect(presented(undefined, 'key=%20%20')).toBeUndefined();
    expect(presented(undefined, 'thread=t-1')).toBeUndefined();
  });

  it('refuses a wrong header even when ?key= is right', () => {
    const secret = 'the-secret';
    expect(tokenMatches(presented(undefined, `key=${secret}`), secret)).toBe(true);
    expect(tokenMatches(presented('Bearer the-secret', 'key=nope'), secret)).toBe(true);
    expect(tokenMatches(presented('Bearer nope', `key=${secret}`), secret)).toBe(false);
  });

  it('matches only the exact secret', () => {
    expect(tokenMatches('abc', 'abc')).toBe(true);
    expect(tokenMatches('abd', 'abc')).toBe(false);
    expect(tokenMatches('ab', 'abc')).toBe(false);
    expect(tokenMatches(undefined, 'abc')).toBe(false);
    expect(tokenMatches('abc', null)).toBe(false);
  });

  it('builds the URL without a key', () => {
    expect(genericWebhookEndpoint('0d6f')).toMatch(/\/api\/webhooks\/inbound\/0d6f$/);
  });
});
