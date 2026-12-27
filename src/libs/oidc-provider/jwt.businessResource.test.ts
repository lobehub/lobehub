import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Tokens for the MCP endpoint and for a deployment's own resources stay on that resource. */

vi.mock('@/envs/auth', () => ({
  authEnv: {
    JWKS_KEY: JSON.stringify({
      keys: [{ alg: 'RS256', e: 'AQAB', kid: 'k', kty: 'RSA', n: 'n', use: 'sig' }],
    }),
    OIDC_ENABLE_API_SCOPES: true,
  },
}));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.example.com' } }));
vi.mock('@/business/server/oidcResources', () => ({
  businessResourceServers: () => ({
    'https://mcp.example.com/mcp': {
      audience: 'https://mcp.example.com/mcp',
      consentScopes: ['mcp', 'mcp:more', 'usage:read'],
      paths: ['/mcp'],
      scope: 'mcp',
    },
    'https://other.example.com': {
      audience: 'urn:other',
      paths: ['/other'],
      scope: 'read write',
    },
    'https://people.example.com': {
      audience: 'urn:people',
      paths: ['/people'],
      scope: 'openid',
    },
  }),
}));

const jwtVerifyMock = vi.fn();
vi.mock('jose', () => ({
  createLocalJWKSet: () => 'keys',
  decodeProtectedHeader: () => ({ kid: 'k' }),
  importJWK: async () => 'key',
  jwtVerify: (...args: unknown[]) => jwtVerifyMock(...args),
}));

const { validateOIDCJWT } = await import('./jwt');
const { businessResourceFor, consentScopesFor, isAudienceAllowedOn, isMcpAudience } =
  await import('./businessResources');

// The deployment gives the MCP endpoint an address of its own.
const MCP = 'https://mcp.example.com/mcp';
const token = (aud: unknown) =>
  jwtVerifyMock.mockResolvedValueOnce({ payload: { aud, client_id: 'c', sub: 'user-1' } });

describe('business resource tokens', () => {
  beforeEach(() => vi.clearAllMocks());

  it('are accepted on their own paths only', async () => {
    token(MCP);
    expect((await validateOIDCJWT('t', { pathname: '/mcp' })).userId).toBe('user-1');
    token(MCP);
    expect((await validateOIDCJWT('t', { pathname: '/mcp/sub' })).userId).toBe('user-1');

    token(MCP);
    await expect(validateOIDCJWT('t', { pathname: '/api/v1/agents' })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    token(MCP);
    await expect(validateOIDCJWT('t', { pathname: '/mcpx' })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    // tRPC and other callers that name no path refuse them.
    token([MCP]);
    await expect(validateOIDCJWT('t')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('leave every other audience as it was', async () => {
    token('urn:lobehub:chat');
    expect((await validateOIDCJWT('t')).userId).toBe('user-1');
    expect(isAudienceAllowedOn('urn:lobehub:chat', undefined)).toBe(true);
    expect(isAudienceAllowedOn(undefined, '/api/v1')).toBe(true);
  });

  it('are told apart by whether they are for the MCP endpoint', () => {
    expect(isMcpAudience(MCP)).toBe(true);
    expect(isMcpAudience([MCP])).toBe(true);
    expect(isMcpAudience('urn:other')).toBe(false);
    expect(isMcpAudience('urn:lobehub:chat')).toBe(false);
    expect(isMcpAudience(undefined)).toBe(false);
  });

  it('name on the consent page what they can do, whatever the client asks for', () => {
    const named = (scopes: string[], resource: unknown) => consentScopesFor({ resource, scopes });
    expect(named(['openid'], MCP)).toEqual(['openid', 'mcp', 'mcp:more', 'usage:read']);
    expect(named(['mcp'], MCP)).toEqual(['mcp', 'mcp:more', 'usage:read']);
    expect(named([], ['https://other.example.com', MCP])).toEqual([
      'read',
      'write',
      'mcp',
      'mcp:more',
      'usage:read',
    ]);
    expect(named(['openid'], 'urn:lobehub:chat')).toEqual(['openid']);
    expect(named(['openid'], undefined)).toEqual(['openid']);
    // A scope of the endpoint says nothing about a token for something else.
    expect(named(['openid', 'mcp'], 'urn:lobehub:chat')).toEqual(['openid']);
    // The API and every sign-in have these, too.
    const shared = ['openid', 'usage:read'];
    expect(named(shared, 'urn:lobehub:chat')).toEqual(shared);
  });

  it('name all of the API where the user could think of the MCP endpoint only', () => {
    const API = 'urn:lobehub:chat';
    const both = { resource: [MCP, API], scopes: ['openid'] };
    expect(consentScopesFor(both)).toContain('api');
    expect(consentScopesFor({ ...both, clientId: 'lca_app' })).toContain('api');
    const again = { missing: { [API]: ['read'] }, resource: API, scopes: ['openid'] };
    expect(consentScopesFor(again)).toEqual(['openid', 'api']);

    // These tokens reach no more than the scopes in them.
    expect(consentScopesFor({ ...both, scopes: ['agent:read'] })).not.toContain('api');
    expect(consentScopesFor({ ...both, clientId: 'lcd_partner' })).not.toContain('api');
  });

  // Nobody has looked at such a client before it asks, so the page has to say it.
  it('name all of the API for a client that is identified by a URL', () => {
    const client = { clientId: 'https://app.test/client.json', scopes: ['openid'] };
    for (const resource of ['urn:lobehub:chat', 'https://app.example.com/api/v1'])
      expect(consentScopesFor({ ...client, resource })).toEqual(['openid', 'api']);
    expect(consentScopesFor({ ...client, resource: MCP })).not.toContain('api');
    // This token reaches no more than the scope in it.
    const narrow = { ...client, resource: 'urn:lobehub:chat', scopes: ['agent:read'] };
    expect(consentScopesFor(narrow)).toEqual(['agent:read']);
  });

  it('are not issued for the usual address once the deployment has given another one', () => {
    expect(businessResourceFor(MCP)).toBeDefined();
    expect(businessResourceFor('https://app.example.com/mcp')).toBeUndefined();
    expect(isMcpAudience('https://app.example.com/mcp')).toBe(false);
  });

  it('keep one for the address of the API away from everything else', async () => {
    const api = 'https://app.example.com/api/v1';
    token(api);
    await expect(validateOIDCJWT('t', { pathname: '/api/v1/agents' })).resolves.toBeTruthy();
    for (const pathname of ['/mcp', '/trpc/lambda', '/api/v10', undefined]) {
      token(api);
      await expect(validateOIDCJWT('t', { pathname })).rejects.toThrow(
        'issued for another resource',
      );
    }
  });

  // Another version of this deployment, or a service with other settings, may know the address.
  it('are refused everywhere when nobody has registered their address', async () => {
    for (const pathname of ['/mcp', '/api/v1/agents', undefined]) {
      token(['https://old.example.com/mcp']);
      await expect(validateOIDCJWT('t', { pathname })).rejects.toThrow(
        'issued for another resource',
      );
    }
  });
});
