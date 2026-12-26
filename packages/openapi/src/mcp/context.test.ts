import { describe, expect, it } from 'vitest';

import type { McpCallContext } from './context';
import { allowsScopes } from './context';

const ctx = (authType: string | null, apiKeyScopes: string[] | null | undefined) =>
  ({
    apiKeyScopes,
    authType,
    choosesWorkspace: false,
    db: {} as never,
    userId: 'user-1',
  }) satisfies McpCallContext;

describe('allowsScopes', () => {
  it('lets a credential not narrowed by scopes reach every capability', () => {
    expect(allowsScopes(ctx('oidc', undefined), ['agent:read', 'file:write'])).toBe(true);
    expect(allowsScopes(ctx(null, undefined), ['file:write'])).toBe(true);
  });

  it('lets a full-access API key reach every capability', () => {
    expect(allowsScopes(ctx('apikey', null), ['file:write'])).toBe(true);
    expect(allowsScopes(ctx('apikey', ['*']), ['file:write'])).toBe(true);
  });

  it('narrows a restricted API key to its scopes', () => {
    const key = ctx('apikey', ['agent:read']);
    expect(allowsScopes(key, ['agent:read'])).toBe(true);
    expect(allowsScopes(key, ['file:write'])).toBe(false);
  });

  it.each(['oidc', 'oauth_client'])('narrows a scoped %s token to its scopes', (authType) => {
    const token = ctx(authType, ['agent:read']);
    expect(allowsScopes(token, ['agent:read'])).toBe(true);
    expect(allowsScopes(token, ['model:invoke'])).toBe(false);
    expect(allowsScopes(token, ['file:read'])).toBe(false);
    expect(allowsScopes(token, ['file:write'])).toBe(false);
  });

  it('needs every scope a capability lists', () => {
    expect(allowsScopes(ctx('oidc', ['agent:read']), ['agent:read', 'model:invoke'])).toBe(false);
    expect(
      allowsScopes(ctx('oidc', ['agent:read', 'model:invoke']), ['agent:read', 'model:invoke']),
    ).toBe(true);
  });
});
