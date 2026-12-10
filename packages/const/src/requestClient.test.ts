import { describe, expect, it } from 'vitest';

import { parseRequestClient, resolveRequestClient } from './requestClient';

describe('resolveRequestClient', () => {
  it('maps both Lobot apps to Lobot', () => {
    expect(resolveRequestClient('lobot-desktop')).toBe('lobot');
    expect(resolveRequestClient('lobot-mobile')).toBe('lobot');
  });

  it('maps LobeHub apps and a request without a client to LobeHub', () => {
    expect(resolveRequestClient('lobehub-desktop')).toBe('lobehub');
    expect(resolveRequestClient('lobehub-mobile')).toBe('lobehub');
    expect(resolveRequestClient(undefined)).toBe('lobehub');
    expect(resolveRequestClient(null)).toBe('lobehub');
    expect(resolveRequestClient('')).toBe('lobehub');
  });

  it('maps any other OIDC client to other', () => {
    expect(resolveRequestClient('lobehub-cli')).toBe('other');
    expect(resolveRequestClient('third-party-app')).toBe('other');
  });
});

describe('parseRequestClient', () => {
  it('keeps a known client and drops anything else', () => {
    expect(parseRequestClient('lobot')).toBe('lobot');
    expect(parseRequestClient('lobehub')).toBe('lobehub');
    expect(parseRequestClient('other')).toBe('other');
    expect(parseRequestClient('Lobot')).toBeUndefined();
    expect(parseRequestClient(1)).toBeUndefined();
    expect(parseRequestClient(undefined)).toBeUndefined();
  });
});
