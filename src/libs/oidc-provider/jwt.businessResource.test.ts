import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Tokens for a deployment's own resource (e.g. Cloud's MCP endpoint) stay on that resource. */

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.example.com' } }));
vi.mock('@/envs/auth', () => ({
  authEnv: {
    JWKS_KEY: JSON.stringify({
      keys: [{ alg: 'RS256', e: 'AQAB', kid: 'k', kty: 'RSA', n: 'n', use: 'sig' }],
    }),
  },
}));
vi.mock('@/business/server/oidcResources', () => ({
  businessResourceServers: () => ({
    'https://app.example.com/mcp': {
      audience: 'https://app.example.com/mcp',
      paths: ['/mcp'],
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
const { isAudienceAllowedOn } = await import('./businessResources');

const MCP = 'https://app.example.com/mcp';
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
