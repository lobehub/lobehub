import { describe, expect, it } from 'vitest';

import { defaultAccessTokenTTL, USER_CLIENT_ACCESS_TOKEN_TTL } from './userClientTTL';

const WEEK = 7 * 24 * 60 * 60;

describe('defaultAccessTokenTTL', () => {
  it('gives tokens of user-created clients one hour', () => {
    expect(USER_CLIENT_ACCESS_TOKEN_TTL).toBe(60 * 60);
    expect(defaultAccessTokenTTL({ clientId: 'lca_abc' }, WEEK)).toBe(60 * 60);
  });

  it('keeps the default for first-party clients', () => {
    expect(defaultAccessTokenTTL({ clientId: 'lobehub-desktop' }, WEEK)).toBe(WEEK);
    expect(defaultAccessTokenTTL({}, WEEK)).toBe(WEEK);
  });

  it('lets a resource server keep its own lifetime', () => {
    expect(
      defaultAccessTokenTTL({ clientId: 'lca_abc', resourceServer: { accessTokenTTL: 120 } }, WEEK),
    ).toBe(120);
  });
});
