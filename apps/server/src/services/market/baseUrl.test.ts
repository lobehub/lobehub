import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_MARKET_BASE_URL, getMarketPublicBaseUrl, getMarketServerBaseUrl } from './baseUrl';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getMarketPublicBaseUrl', () => {
  it('uses MARKET_BASE_URL when it is set', () => {
    vi.stubEnv('MARKET_BASE_URL', 'https://market.example.com');

    expect(getMarketPublicBaseUrl()).toBe('https://market.example.com');
  });

  it('falls back to the official Market when MARKET_BASE_URL is unset or empty', () => {
    vi.stubEnv('MARKET_BASE_URL', undefined);
    expect(getMarketPublicBaseUrl()).toBe(DEFAULT_MARKET_BASE_URL);

    vi.stubEnv('MARKET_BASE_URL', '');
    expect(getMarketPublicBaseUrl()).toBe('https://market.lobehub.com');
  });

  it('returns MARKET_BASE_URL verbatim, trailing slash included', () => {
    vi.stubEnv('MARKET_BASE_URL', 'https://market.example.com/');

    expect(getMarketPublicBaseUrl()).toBe('https://market.example.com/');
  });

  it('ignores MARKET_INTERNAL_URL', () => {
    vi.stubEnv('MARKET_BASE_URL', 'https://market.example.com');
    vi.stubEnv('MARKET_INTERNAL_URL', 'http://market.internal:3000');

    expect(getMarketPublicBaseUrl()).toBe('https://market.example.com');
  });
});

describe('getMarketServerBaseUrl', () => {
  it('prefers MARKET_INTERNAL_URL over MARKET_BASE_URL', () => {
    vi.stubEnv('MARKET_BASE_URL', 'https://market.example.com');
    vi.stubEnv('MARKET_INTERNAL_URL', 'http://market.internal:3000');

    expect(getMarketServerBaseUrl()).toBe('http://market.internal:3000');
  });

  it('falls back to MARKET_BASE_URL when MARKET_INTERNAL_URL is unset', () => {
    vi.stubEnv('MARKET_BASE_URL', 'https://market.example.com');
    vi.stubEnv('MARKET_INTERNAL_URL', undefined);

    expect(getMarketServerBaseUrl()).toBe('https://market.example.com');
  });

  it('falls back to the official Market when neither variable is set', () => {
    vi.stubEnv('MARKET_BASE_URL', undefined);
    vi.stubEnv('MARKET_INTERNAL_URL', undefined);

    expect(getMarketServerBaseUrl()).toBe('https://market.lobehub.com');
  });

  it('treats empty or blank values as unset', () => {
    vi.stubEnv('MARKET_BASE_URL', '');
    vi.stubEnv('MARKET_INTERNAL_URL', '');
    expect(getMarketServerBaseUrl()).toBe('https://market.lobehub.com');

    vi.stubEnv('MARKET_BASE_URL', 'https://market.example.com');
    vi.stubEnv('MARKET_INTERNAL_URL', '   ');
    expect(getMarketServerBaseUrl()).toBe('https://market.example.com');
  });

  it('strips trailing slashes from MARKET_INTERNAL_URL', () => {
    vi.stubEnv('MARKET_INTERNAL_URL', 'http://market.internal:3000//');

    expect(getMarketServerBaseUrl()).toBe('http://market.internal:3000');
  });

  it('keeps MARKET_BASE_URL verbatim on fallback, so existing URLs do not change', () => {
    vi.stubEnv('MARKET_BASE_URL', 'https://market.example.com/');
    vi.stubEnv('MARKET_INTERNAL_URL', '');

    expect(getMarketServerBaseUrl()).toBe('https://market.example.com/');
  });
});
