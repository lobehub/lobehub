import { describe, expect, it } from 'vitest';

import { parseSSOProviders, resolveTrustedSSOProviders } from './server';

describe('parseSSOProviders', () => {
  it('should return empty array when input is undefined', () => {
    expect(parseSSOProviders(undefined)).toEqual([]);
  });

  it('should return empty array when input is empty string', () => {
    expect(parseSSOProviders('')).toEqual([]);
  });

  it('should return empty array when input contains only whitespace', () => {
    expect(parseSSOProviders('   ')).toEqual([]);
  });

  it('should parse single provider', () => {
    expect(parseSSOProviders('google')).toEqual(['google']);
  });

  it('should parse multiple providers separated by English comma', () => {
    expect(parseSSOProviders('google,github,microsoft')).toEqual(['google', 'github', 'microsoft']);
  });

  it('should parse multiple providers separated by Chinese comma', () => {
    expect(parseSSOProviders('google，github，microsoft')).toEqual([
      'google',
      'github',
      'microsoft',
    ]);
  });

  it('should parse providers with mixed comma separators', () => {
    expect(parseSSOProviders('google,github，microsoft')).toEqual([
      'google',
      'github',
      'microsoft',
    ]);
  });

  it('should trim whitespace from providers', () => {
    expect(parseSSOProviders(' google , github , microsoft ')).toEqual([
      'google',
      'github',
      'microsoft',
    ]);
  });

  it('should filter out empty entries', () => {
    expect(parseSSOProviders('google,,github,，,microsoft')).toEqual([
      'google',
      'github',
      'microsoft',
    ]);
  });

  it('should trim leading and trailing whitespace from input', () => {
    expect(parseSSOProviders('  google,github  ')).toEqual(['google', 'github']);
  });
});

describe('resolveTrustedSSOProviders', () => {
  it('trusts no provider by default, even when several are enabled', () => {
    expect(resolveTrustedSSOProviders(['google', 'github', 'keycloak'])).toEqual([]);
    expect(resolveTrustedSSOProviders(['google', 'github', 'keycloak'], '')).toEqual([]);
  });

  it('trusts only the providers the operator lists', () => {
    expect(resolveTrustedSSOProviders(['google', 'github', 'keycloak'], 'github')).toEqual([
      'github',
    ]);
  });

  it('drops listed providers that are not enabled', () => {
    expect(resolveTrustedSSOProviders(['google'], 'google，keycloak')).toEqual(['google']);
  });

  it('compares providers by resolved provider ID and drops unknown names', () => {
    const resolve = (provider: string) =>
      ({ 'google': 'google', 'microsoft': 'microsoft', 'microsoft-entra-id': 'microsoft' })[
        provider
      ];

    expect(
      resolveTrustedSSOProviders(['microsoft-entra-id'], 'microsoft-entra-id', resolve),
    ).toEqual(['microsoft']);
    expect(resolveTrustedSSOProviders(['microsoft-entra-id'], 'microsoft', resolve)).toEqual([
      'microsoft',
    ]);
    expect(resolveTrustedSSOProviders(['google'], 'google,unknown', resolve)).toEqual(['google']);
  });

  it('removes duplicate entries', () => {
    expect(resolveTrustedSSOProviders(['google'], 'google, google')).toEqual(['google']);
  });
});
