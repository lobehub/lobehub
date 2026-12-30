import { API_KEY_PREFIX } from '@lobechat/utils/apiKey';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TokenKeysUnavailableError } from '@/libs/oidc-provider/tokenKeysError';

import { requireAuth, userAuthMiddleware } from './auth';

interface TestHonoEnv {
  Variables: {
    apiKeyWorkspaceId: string | null | undefined;
    authData: unknown;
    authorizationHeader: string | null;
    authType: string | null;
    userId: string | null;
  };
}

const {
  mockApiKeyFindByKey,
  mockApiKeyUpdateLastUsed,
  mockAssertOIDCUserActive,
  mockAuthEnv,
  mockGetServerDB,
  mockExtractBearerToken,
  mockDebugLog,
  mockServerDB,
  mockValidateApiKeyFormat,
  mockValidateOIDCJWT,
} = vi.hoisted(() => ({
  mockApiKeyFindByKey: vi.fn(),
  mockApiKeyUpdateLastUsed: vi.fn(),
  mockAssertOIDCUserActive: vi.fn(),
  mockAuthEnv: { ENABLE_OIDC: true },
  mockExtractBearerToken: vi.fn(),
  mockGetServerDB: vi.fn(),
  mockDebugLog: vi.fn(),
  mockServerDB: {},
  mockValidateApiKeyFormat: vi.fn(),
  mockValidateOIDCJWT: vi.fn(),
}));

vi.mock('debug', () => ({
  default: vi.fn(() => mockDebugLog),
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: mockGetServerDB,
}));

vi.mock('@/database/models/apiKey', () => ({
  ApiKeyModel: class {
    static findByKey = mockApiKeyFindByKey;
    updateLastUsed = mockApiKeyUpdateLastUsed;
  },
}));

vi.mock('@/envs/auth', () => ({
  authEnv: mockAuthEnv,
}));

vi.mock('@/libs/oidc-provider/access-control', () => ({
  assertOIDCUserActive: mockAssertOIDCUserActive,
  revocableIssuedAt: (tokenData: { iat?: unknown; purpose?: unknown }) =>
    tokenData.purpose || typeof tokenData.iat !== 'number' ? undefined : tokenData.iat,
}));

vi.mock('@/libs/oidc-provider/jwt', () => ({
  validateOIDCJWT: mockValidateOIDCJWT,
}));

vi.mock('@/utils/apiKey', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    validateApiKeyFormat: mockValidateApiKeyFormat,
  };
});

vi.mock('@/utils/server/auth', () => ({
  extractBearerToken: mockExtractBearerToken,
}));

const createApp = () => {
  const app = new Hono<TestHonoEnv>();

  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();

    return c.text(error.message, 500);
  });

  app.use('*', userAuthMiddleware);
  app.get('/api/v1/agent/inbox/runs', requireAuth, (c) => c.json({ userId: c.get('userId') }));
  app.post('/mcp', requireAuth, (c) => c.json({ userId: c.get('userId') }));
  app.post('/mcpx', requireAuth, (c) => c.json({ userId: c.get('userId') }));
  app.get('/api/v1/anthropic/v1/models', (c) =>
    c.json({ authType: c.get('authType'), userId: c.get('userId') }),
  );
  app.get('/protected', requireAuth, (c) =>
    c.json({
      apiKeyWorkspaceId: c.get('apiKeyWorkspaceId') ?? null,
      authType: c.get('authType'),
      userId: c.get('userId'),
    }),
  );

  return app;
};

describe('OpenAPI auth middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthEnv.ENABLE_OIDC = true;
    mockExtractBearerToken.mockReturnValue('oidc-token');
    mockGetServerDB.mockResolvedValue(mockServerDB);
    mockApiKeyFindByKey.mockResolvedValue(null);
    mockApiKeyUpdateLastUsed.mockResolvedValue(undefined);
    mockValidateApiKeyFormat.mockReturnValue(false);
    mockValidateOIDCJWT.mockResolvedValue({
      tokenData: { sub: 'oidc-user' },
      userId: 'oidc-user',
    });
    mockAssertOIDCUserActive.mockResolvedValue(undefined);
  });

  it('should authenticate an active OIDC bearer token', async () => {
    const app = createApp();

    const response = await app.request('/protected', {
      headers: { Authorization: 'Bearer oidc-token' },
    });

    await expect(response.json()).resolves.toEqual({
      apiKeyWorkspaceId: null,
      authType: 'oidc',
      userId: 'oidc-user',
    });
    expect(response.status).toBe(200);
    // The path goes along, so a token for a deployment's own resource stays on that resource.
    expect(mockValidateOIDCJWT).toHaveBeenCalledWith('oidc-token', {
      allowClientCredentials: false,
      allowScopedTokens: true,
      pathname: '/protected',
      verifier: 'openapi',
    });
    expect(mockAssertOIDCUserActive).toHaveBeenCalledWith(mockServerDB, 'oidc-user', {
      issuedAt: undefined,
    });
  });

  it('does not accept an operation token on ordinary OpenAPI routes', async () => {
    mockValidateOIDCJWT.mockResolvedValueOnce({
      tokenData: { purpose: 'hetero-operation', sub: 'oidc-user' },
      userId: 'oidc-user',
    });

    const response = await createApp().request('/protected', {
      headers: { Authorization: 'Bearer operation-token' },
    });

    expect(response.status).toBe(401);
    expect(mockAssertOIDCUserActive).not.toHaveBeenCalled();
  });

  it('does not call a token invalid that nobody could check', async () => {
    mockValidateOIDCJWT.mockRejectedValueOnce(new TokenKeysUnavailableError());

    const response = await createApp().request('/protected', {
      headers: { Authorization: 'Bearer oidc-token' },
    });

    expect(response.status).toBe(503);
  });

  it('should reject an inactive OIDC bearer token without authenticating the request', async () => {
    const app = createApp();
    const inactiveError = Object.assign(new Error('OIDC user is no longer active'), {
      code: 'UNAUTHORIZED',
    });
    mockValidateOIDCJWT.mockResolvedValueOnce({
      tokenData: { sub: 'banned-user' },
      userId: 'banned-user',
    });
    mockAssertOIDCUserActive.mockRejectedValueOnce(inactiveError);

    const response = await app.request('/protected', {
      headers: { Authorization: 'Bearer oidc-token' },
    });

    expect(response.status).toBe(401);
    expect(mockAssertOIDCUserActive).toHaveBeenCalledWith(mockServerDB, 'banned-user', {
      issuedAt: undefined,
    });
  });

  it('should expose the workspace scope of an API Key to downstream middleware', async () => {
    mockExtractBearerToken.mockReturnValueOnce(`${API_KEY_PREFIX}workspacekey01`);
    mockValidateApiKeyFormat.mockReturnValueOnce(true);
    mockApiKeyFindByKey.mockResolvedValueOnce({
      enabled: true,
      expiresAt: null,
      id: 'api-key-1',
      name: 'Workspace key',
      userId: 'user-1',
      workspaceId: 'workspace-1',
    });

    const response = await createApp().request('/protected', {
      headers: { Authorization: `Bearer ${API_KEY_PREFIX}workspacekey01` },
    });

    await expect(response.json()).resolves.toEqual({
      apiKeyWorkspaceId: 'workspace-1',
      authType: 'apikey',
      userId: 'user-1',
    });
    expect(response.status).toBe(200);
  });

  it('should expose a null workspace scope for a personal API Key', async () => {
    mockExtractBearerToken.mockReturnValueOnce(`${API_KEY_PREFIX}personalkey001`);
    mockValidateApiKeyFormat.mockReturnValueOnce(true);
    mockApiKeyFindByKey.mockResolvedValueOnce({
      enabled: true,
      expiresAt: null,
      id: 'api-key-2',
      name: 'Personal key',
      userId: 'user-1',
      workspaceId: null,
    });

    const response = await createApp().request('/protected', {
      headers: { Authorization: `Bearer ${API_KEY_PREFIX}personalkey001` },
    });

    await expect(response.json()).resolves.toEqual({
      apiKeyWorkspaceId: null,
      authType: 'apikey',
      userId: 'user-1',
    });
    expect(response.status).toBe(200);
  });

  describe('x-api-key on the Anthropic-compatible routes', () => {
    const apiKey = `${API_KEY_PREFIX}anthropickey001`;

    beforeEach(() => {
      mockExtractBearerToken.mockReturnValue(undefined);
      mockValidateApiKeyFormat.mockImplementation((key: string) => key.startsWith(API_KEY_PREFIX));
      mockApiKeyFindByKey.mockResolvedValue({
        enabled: true,
        expiresAt: null,
        id: 'api-key-3',
        name: 'Claude Code',
        userId: 'user-1',
        workspaceId: null,
      });
    });

    it('authenticates a LobeHub API key sent the way Anthropic SDKs send theirs', async () => {
      const response = await createApp().request('/api/v1/anthropic/v1/models', {
        headers: { 'x-api-key': apiKey },
      });

      await expect(response.json()).resolves.toEqual({ authType: 'apikey', userId: 'user-1' });
      expect(mockApiKeyFindByKey).toHaveBeenCalledWith(mockServerDB, apiKey);
    });

    it('ignores the header on every other route', async () => {
      const response = await createApp().request('/protected', {
        headers: { 'x-api-key': apiKey },
      });

      expect(response.status).toBe(401);
      expect(mockApiKeyFindByKey).not.toHaveBeenCalled();
    });

    it('leaves an operation token in the header to the relay', async () => {
      const response = await createApp().request('/api/v1/anthropic/v1/models', {
        headers: { 'x-api-key': 'eyJhbGciOiJIUzI1NiJ9.operation.token' },
      });

      await expect(response.json()).resolves.toEqual({ authType: null, userId: null });
      expect(mockApiKeyFindByKey).not.toHaveBeenCalled();
      expect(mockValidateOIDCJWT).not.toHaveBeenCalled();
    });
  });

  it('should re-read API Key authorization changes on every request', async () => {
    mockExtractBearerToken.mockReturnValue(`${API_KEY_PREFIX}workspacekey01`);
    mockValidateApiKeyFormat.mockReturnValue(true);
    mockApiKeyFindByKey
      .mockResolvedValueOnce({
        enabled: true,
        expiresAt: null,
        id: 'api-key-1',
        name: 'Workspace key',
        scopes: ['agent:read'],
        userId: 'user-1',
        workspaceId: 'workspace-1',
      })
      .mockResolvedValueOnce({
        enabled: false,
        expiresAt: null,
        id: 'api-key-1',
        name: 'Workspace key',
        scopes: ['agent:read'],
        userId: 'user-1',
        workspaceId: 'workspace-1',
      });
    const app = createApp();

    expect(
      (
        await app.request('/protected', {
          headers: { Authorization: `Bearer ${API_KEY_PREFIX}workspacekey01` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('/protected', {
          headers: { Authorization: `Bearer ${API_KEY_PREFIX}workspacekey01` },
        })
      ).status,
    ).toBe(401);
    expect(mockApiKeyFindByKey).toHaveBeenCalledTimes(2);
  });

  it('accepts an agent inbox key on the agent inbox only', async () => {
    mockExtractBearerToken.mockReturnValue(`${API_KEY_PREFIX}inboxkey00001`);
    mockValidateApiKeyFormat.mockReturnValue(true);
    mockApiKeyFindByKey.mockResolvedValue({
      enabled: true,
      expiresAt: null,
      id: 'api-key-inbox',
      name: 'Dot inbox',
      scopes: ['agent-inbox:agt_dot'],
      userId: 'user-1',
      workspaceId: null,
    });
    const app = createApp();
    const headers = { Authorization: `Bearer ${API_KEY_PREFIX}inboxkey00001` };

    const inbox = await app.request('/api/v1/agent/inbox/runs', { headers });
    expect(inbox.status).toBe(200);
    expect(await inbox.json()).toEqual({ userId: 'user-1' });

    expect((await app.request('/protected', { headers })).status).toBe(401);
    expect((await app.request('/api/v1/agent/inboxes', { headers })).status).toBe(404);
  });

  it('accepts an agent inbox key on the MCP endpoint, which serves the same inbox', async () => {
    mockExtractBearerToken.mockReturnValue(`${API_KEY_PREFIX}inboxkey00001`);
    mockValidateApiKeyFormat.mockReturnValue(true);
    mockApiKeyFindByKey.mockResolvedValue({
      enabled: true,
      expiresAt: null,
      id: 'api-key-inbox',
      name: 'Dot inbox',
      scopes: ['agent-inbox:agt_dot'],
      userId: 'user-1',
      workspaceId: null,
    });
    const app = createApp();
    const headers = { Authorization: `Bearer ${API_KEY_PREFIX}inboxkey00001` };

    const mcp = await app.request('/mcp', { headers, method: 'POST' });
    expect(mcp.status).toBe(200);
    expect(await mcp.json()).toEqual({ userId: 'user-1' });
    // A path that merely starts with the same letters is not the endpoint.
    expect((await app.request('/mcpx', { headers, method: 'POST' })).status).toBe(401);
  });

  it('should not log API Key fragments', async () => {
    const rawApiKey = 'sk-lh-logregression1';
    mockExtractBearerToken.mockReturnValue(rawApiKey);
    mockValidateApiKeyFormat.mockReturnValue(true);
    mockApiKeyFindByKey.mockResolvedValueOnce({
      enabled: true,
      expiresAt: null,
      id: 'api-key-log',
      name: 'Log regression key',
      userId: 'user-log',
      workspaceId: null,
    });

    const response = await createApp().request('/protected', {
      headers: { Authorization: `Bearer ${rawApiKey}` },
    });

    expect(response.status).toBe(200);
    expect(mockDebugLog).toHaveBeenCalledWith('Bearer token received: present');

    const leakedPrefix = rawApiKey.slice(0, 10);
    for (const value of mockDebugLog.mock.calls.flat()) {
      if (typeof value === 'string') expect(value).not.toContain(leakedPrefix);
    }
  });
});
