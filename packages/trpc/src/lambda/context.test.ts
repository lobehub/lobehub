import { AUTH_FAILURE_HEADER } from '@lobechat/desktop-bridge';
import { API_KEY_PREFIX } from '@lobechat/utils/apiKey';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiKeyModel } from '@/database/models/apiKey';
import { LOBE_CHAT_OIDC_AUTH_HEADER } from '@/envs/auth';
import { TokenKeysUnavailableError } from '@/libs/oidc-provider/tokenKeysError';
import { createRouteRequest } from '@/server/utils/routeRequest';

import { createContextInner, createLambdaContext } from './context';

const {
  mockAssertOIDCUserActive,
  mockExtractTraceContext,
  mockFindByKey,
  mockGetSession,
  mockIsOIDCUserInactiveError,
  mockUpdateLastUsed,
  mockValidateOIDCJWT,
} = vi.hoisted(() => ({
  mockAssertOIDCUserActive: vi.fn(),
  mockExtractTraceContext: vi.fn(),
  mockFindByKey: vi.fn(),
  mockGetSession: vi.fn(),
  mockIsOIDCUserInactiveError: vi.fn(),
  mockUpdateLastUsed: vi.fn(),
  mockValidateOIDCJWT: vi.fn(),
}));

vi.mock('@/auth', () => ({
  auth: {
    api: {
      getSession: mockGetSession,
    },
  },
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/database/models/apiKey', () => ({
  ApiKeyModel: Object.assign(
    vi.fn(function (_db: unknown, userId: string) {
      return {
        updateLastUsed: userId ? mockUpdateLastUsed : vi.fn(),
      };
    }),
    {
      findByKey: mockFindByKey,
    },
  ),
}));

vi.mock('@/envs/auth', () => ({
  LOBE_CHAT_AUTH_HEADER: 'X-lobe-chat-auth',
  LOBE_CHAT_OIDC_AUTH_HEADER: 'Oidc-Auth',
  authEnv: {
    ENABLE_OIDC: true,
  },
}));

vi.mock('@/libs/observability/traceparent', () => ({
  extractTraceContext: mockExtractTraceContext,
}));

vi.mock('@/libs/oidc-provider/jwt', () => ({
  validateOIDCJWT: mockValidateOIDCJWT,
}));

vi.mock('@/libs/oidc-provider/access-control', () => ({
  assertOIDCUserActive: mockAssertOIDCUserActive,
  isOIDCUserInactiveError: mockIsOIDCUserInactiveError,
  revocableIssuedAt: (tokenData: { iat?: unknown; purpose?: unknown }) =>
    tokenData.purpose || typeof tokenData.iat !== 'number' ? undefined : tokenData.iat,
}));

vi.mock('@/utils/apiKey', async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  return {
    ...actual,
    isApiKeyExpired: vi.fn().mockReturnValue(false),
  };
});

const mockCanUseWorkspaceApiKeys = vi.hoisted(() => vi.fn(async () => true));

const mockGetRequestClientGeo = vi.hoisted(() => vi.fn());
vi.mock('@/utils/requestClientGeo', () => ({ getRequestClientGeo: mockGetRequestClientGeo }));

const mockGetRequestClientIP = vi.hoisted(() => vi.fn());
vi.mock('@/utils/requestClientIP', async (importOriginal) => {
  const actual = (await importOriginal()) as {
    getRequestClientIP: (headers: Headers) => string | undefined;
  };
  mockGetRequestClientIP.mockImplementation(actual.getRequestClientIP);
  return { getRequestClientIP: mockGetRequestClientIP };
});

vi.mock('@/business/server/workspaceApiKey', () => ({
  canUseWorkspaceApiKeys: mockCanUseWorkspaceApiKeys,
}));

const mockHasActiveWorkspaceMembership = vi.hoisted(() => vi.fn(async () => true));

vi.mock('@/database/models/workspace', () => ({
  hasActiveWorkspaceMembership: mockHasActiveWorkspaceMembership,
}));

describe('createContextInner', () => {
  it('should create context with default values when no params provided', async () => {
    const context = await createContextInner();

    expect(context).toMatchObject({
      clientMetadata: { type: 'unknown' },
      marketAccessToken: undefined,
      oidcAuth: undefined,
      userAgent: undefined,
      userId: undefined,
    });
    expect(context.resHeaders).toBeInstanceOf(Headers);
  });

  it('should create context with userId', async () => {
    const context = await createContextInner({ userId: 'user-123' });

    expect(context.userId).toBe('user-123');
  });

  it('should create context with user agent', async () => {
    const context = await createContextInner({
      userAgent: 'Mozilla/5.0',
    });

    expect(context.userAgent).toBe('Mozilla/5.0');
  });

  it('should create context with client metadata', async () => {
    const context = await createContextInner({
      clientMetadata: {
        platform: 'ios',
        type: 'mobile',
        version: '1.2.0',
      },
    });

    expect(context.clientMetadata).toEqual({
      platform: 'ios',
      type: 'mobile',
      version: '1.2.0',
    });
  });

  it('should create context with market access token', async () => {
    const context = await createContextInner({
      marketAccessToken: 'mp-token-xyz',
    });

    expect(context.marketAccessToken).toBe('mp-token-xyz');
  });

  it('should create context with oidcClientId', async () => {
    const context = await createContextInner({ oidcClientId: 'lca_client_1' });

    expect(context.oidcClientId).toBe('lca_client_1');
  });

  it('should create context with OIDC auth data', async () => {
    const oidcAuth = {
      sub: 'oidc-user-123',
      payload: { iss: 'https://issuer.com', aud: 'client-id' },
    };

    const context = await createContextInner({ oidcAuth });

    expect(context.oidcAuth).toEqual(oidcAuth);
  });

  it('should create context with all parameters combined', async () => {
    const params = {
      userId: 'user-123',
      userAgent: 'Test Agent',
      marketAccessToken: 'mp-token',
      oidcAuth: {
        sub: 'oidc-sub',
        payload: { data: 'test' },
      },
    };

    const context = await createContextInner(params);

    expect(context).toMatchObject({
      userId: 'user-123',
      userAgent: 'Test Agent',
      marketAccessToken: 'mp-token',
      oidcAuth: { sub: 'oidc-sub', payload: { data: 'test' } },
    });
  });

  it('should always include response headers', async () => {
    const context1 = await createContextInner();
    const context2 = await createContextInner({ userId: 'test' });

    expect(context1.resHeaders).toBeInstanceOf(Headers);
    expect(context2.resHeaders).toBeInstanceOf(Headers);
  });

  it('should keep provided traceContext', async () => {
    const traceContext = { test: 'ctx' } as any;
    const ctx = await createContextInner({ traceContext });

    expect(ctx.traceContext).toBe(traceContext);
  });
});

describe('createLambdaContext', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExtractTraceContext.mockReturnValue(undefined);
    mockGetSession.mockResolvedValue({ user: { id: 'session-user' } });
    mockAssertOIDCUserActive.mockResolvedValue(undefined);
    mockIsOIDCUserInactiveError.mockReturnValue(false);
    mockValidateOIDCJWT.mockResolvedValue({
      tokenData: { sub: 'oidc-user' },
      userId: 'oidc-user',
    });
    mockUpdateLastUsed.mockResolvedValue(undefined);
  });

  it('should expose parsed web client metadata', async () => {
    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: {
        'user-agent': 'Mozilla/5.0 Chrome/140.0.0.0',
        'x-lobe-client-version': '2.2.10',
      },
    });

    const context = await createLambdaContext(request);

    expect(context.clientMetadata).toEqual({
      type: 'web',
      version: '2.2.10',
    });
  });

  it('reads the Work types the client renders', async () => {
    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: { 'x-lobe-work-types': 'artboard,file' },
    });

    const context = await createLambdaContext(request);

    expect(context.workTypeOptIn).toEqual({ includeArtboardWorks: true, includeFileWorks: true });
  });

  it('leaves the Work opt-in empty when the client sent none', async () => {
    const context = await createLambdaContext(
      createRouteRequest('https://example.com/trpc/lambda'),
    );

    expect(context.workTypeOptIn).toEqual({});
  });

  it('should carry the one-shot relay headers of the requesting tab', async () => {
    const channel = 'llmcall:user-1:0b7c1d2e-aaaa';
    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: { 'x-lobe-client-id': 'tab-a', 'x-lobe-llm-relay-channel': channel },
    });

    const context = await createLambdaContext(request);

    expect(context.llmRelay).toEqual({ channel, clientId: 'tab-a' });
  });

  // Procedures of one batch share the request headers but each opens its own
  // relay scope: they would share the channel and its call ids. The browser
  // sends relayed calls unbatched, so a batch never gets relayed.
  it('should ignore the one-shot relay headers on a batched request', async () => {
    const channel = 'llmcall:user-1:0b7c1d2e-aaaa';
    const request = createRouteRequest(
      'https://example.com/trpc/lambda/task.analyzeIntent,verify.generateGoalPlan?batch=1',
      { headers: { 'x-lobe-client-id': 'tab-a', 'x-lobe-llm-relay-channel': channel } },
    );

    const context = await createLambdaContext(request);

    expect(context.llmRelay).toBeUndefined();
  });

  it('should resolve clientIp through the overridable request IP module', async () => {
    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: { 'x-forwarded-for': '198.51.100.3, 10.0.0.1' },
    });

    const context = await createLambdaContext(request);

    expect(mockGetRequestClientIP).toHaveBeenCalledWith(request.headers);
    expect(context.clientIp).toBe('198.51.100.3');
  });

  it('should resolve clientGeo through the overridable request geo module', async () => {
    const geo = { city: 'Tokyo', country: 'JP', region: 'JP-13' };
    mockGetRequestClientGeo.mockReturnValueOnce(geo);
    const request = createRouteRequest('https://example.com/trpc/lambda');

    const context = await createLambdaContext(request);

    expect(mockGetRequestClientGeo).toHaveBeenCalledWith(request.headers);
    expect(context.clientGeo).toEqual(geo);
  });

  it('does not take a user for signed out whose token nobody could check', async () => {
    mockValidateOIDCJWT.mockRejectedValueOnce(new TokenKeysUnavailableError());
    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: { [LOBE_CHAT_OIDC_AUTH_HEADER]: 'oidc-token' },
    });

    await expect(createLambdaContext(request)).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });

  it('should authenticate with API key and skip session fallback', async () => {
    const apiKeyRecord = makeApiKeyRecord(null) satisfies NonNullable<
      Awaited<ReturnType<typeof ApiKeyModel.findByKey>>
    >;

    vi.mocked(ApiKeyModel.findByKey).mockResolvedValue(apiKeyRecord);

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: {
        'X-API-Key': `${API_KEY_PREFIX}aaaaaaaaaaaaaaaa`,
      },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBe('api-user');
    expect(mockGetSession).not.toHaveBeenCalled();
    expect(mockValidateOIDCJWT).not.toHaveBeenCalled();
  });

  const makeApiKeyRecord = (workspaceId: string | null) =>
    ({
      accessedAt: new Date(),
      createdAt: new Date(),
      enabled: true,
      expiresAt: null,
      id: 'key-1',
      key: 'encrypted-key',
      keyHash: 'hashed-key',
      lastUsedAt: null,
      name: 'Test API Key',
      scopes: null,
      updatedAt: new Date(),
      userId: 'api-user',
      workspaceId,
    }) satisfies NonNullable<Awaited<ReturnType<typeof ApiKeyModel.findByKey>>>;

  it('should reject a personal API key that requests workspace data', async () => {
    vi.mocked(ApiKeyModel.findByKey).mockResolvedValue(makeApiKeyRecord(null));

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: {
        'X-API-Key': `${API_KEY_PREFIX}aaaaaaaaaaaaaaaa`,
        'X-Workspace-Id': 'ws-1',
      },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBeNull();
    expect(context.workspaceId).toBeUndefined();
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  it('should reject a workspace API key replayed against another workspace', async () => {
    vi.mocked(ApiKeyModel.findByKey).mockResolvedValue(makeApiKeyRecord('ws-1'));

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: {
        'X-API-Key': `${API_KEY_PREFIX}aaaaaaaaaaaaaaaa`,
        'X-Workspace-Id': 'ws-2',
      },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBeNull();
    expect(context.workspaceId).toBeUndefined();
  });

  it('should bind a workspace API key to its own workspace even without the header', async () => {
    vi.mocked(ApiKeyModel.findByKey).mockResolvedValue(makeApiKeyRecord('ws-1'));

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: {
        'X-API-Key': `${API_KEY_PREFIX}aaaaaaaaaaaaaaaa`,
      },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBe('api-user');
    expect(context.workspaceId).toBe('ws-1');
  });

  it('should reject a workspace API key whose issuer is no longer an active member', async () => {
    vi.mocked(ApiKeyModel.findByKey).mockResolvedValue(makeApiKeyRecord('ws-1'));
    mockHasActiveWorkspaceMembership.mockResolvedValueOnce(false);

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: {
        'X-API-Key': `${API_KEY_PREFIX}aaaaaaaaaaaaaaaa`,
        'X-Workspace-Id': 'ws-1',
      },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBeNull();
    expect(context.workspaceId).toBeUndefined();
    expect(mockHasActiveWorkspaceMembership).toHaveBeenCalledWith(expect.anything(), {
      userId: 'api-user',
      workspaceId: 'ws-1',
    });
  });

  it('should reject a workspace API key when the workspace entitlement is gone', async () => {
    vi.mocked(ApiKeyModel.findByKey).mockResolvedValue(makeApiKeyRecord('ws-1'));
    mockCanUseWorkspaceApiKeys.mockResolvedValueOnce(false);

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: {
        'X-API-Key': `${API_KEY_PREFIX}aaaaaaaaaaaaaaaa`,
        'X-Workspace-Id': 'ws-1',
      },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBeNull();
    expect(context.workspaceId).toBeUndefined();
    expect(mockCanUseWorkspaceApiKeys).toHaveBeenCalledWith('ws-1');
  });

  it('should collapse a blank workspace scope instead of carrying it into every model', async () => {
    // ROOT CAUSE:
    //
    // `''` is not a workspace. When a caller resolves "no workspace" into a
    // blank string, every model built from this context writes
    // `workspace_id = ''`, which the foreign key to `workspaces` rejects — the
    // whole statement fails, so not even a single chat message could be
    // persisted. This context is the funnel every lambda request passes
    // through, so the collapse belongs here rather than at each of the ~90
    // model constructors.
    //
    // Before: `ctx.workspaceId` was `''`.
    // After: it is `undefined`, which is how the context already spells
    // "personal" (see the API-key assertions above).
    expect(
      (await createContextInner({ userId: 'user-1', workspaceId: '' })).workspaceId,
    ).toBeUndefined();
    expect(
      (await createContextInner({ userId: 'user-1', workspaceId: '   ' })).workspaceId,
    ).toBeUndefined();
    expect(
      (await createContextInner({ userId: 'user-1', workspaceId: null })).workspaceId,
    ).toBeUndefined();

    // A real scope still comes through, trimmed.
    expect(
      (await createContextInner({ userId: 'user-1', workspaceId: ' ws-1 ' })).workspaceId,
    ).toBe('ws-1');
  });

  it('should accept a workspace API key with a matching workspace header', async () => {
    vi.mocked(ApiKeyModel.findByKey).mockResolvedValue(makeApiKeyRecord('ws-1'));

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: {
        'X-API-Key': `${API_KEY_PREFIX}aaaaaaaaaaaaaaaa`,
        'X-Workspace-Id': 'ws-1',
      },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBe('api-user');
    expect(context.workspaceId).toBe('ws-1');
  });

  it('should reject invalid API key without falling back to OIDC or session', async () => {
    vi.mocked(ApiKeyModel.findByKey).mockResolvedValue(null);

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: {
        'Oidc-Auth': 'oidc-token',
        'X-API-Key': `${API_KEY_PREFIX}bbbbbbbbbbbbbbbb`,
      },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBeNull();
    expect(mockValidateOIDCJWT).not.toHaveBeenCalled();
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  it('should use session auth when no API key header is present', async () => {
    const request = createRouteRequest('https://example.com/trpc/lambda');

    const context = await createLambdaContext(request);

    expect(context.userId).toBe('session-user');
    expect(mockGetSession).toHaveBeenCalledOnce();
  });

  it('should authenticate with active OIDC auth and skip session fallback', async () => {
    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: { 'Oidc-Auth': 'oidc-token' },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBe('oidc-user');
    expect(context.oidcAuth?.sub).toBe('oidc-user');
    expect(mockAssertOIDCUserActive).toHaveBeenCalledWith(expect.any(Object), 'oidc-user', {
      issuedAt: undefined,
    });
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  it('carries the sandbox Topic posting grant only for the signed sandbox purpose', async () => {
    for (const purpose of ['cli-sandbox', undefined]) {
      mockValidateOIDCJWT.mockResolvedValueOnce({
        payload: {
          channel_post_operation_id: 'op-topic',
          device_exec_operation_id: 'op-device',
          device_exec_workspace_id: 'ws-device',
        },
        tokenData: { purpose, sub: 'oidc-user' },
        userId: 'oidc-user',
      });
      const request = createRouteRequest('https://example.com/trpc/lambda', {
        headers: { 'Oidc-Auth': 'oidc-token' },
      });
      const context = await createLambdaContext(request);
      expect(context.oidcAuth?.channel_post_operation_id).toBe(purpose ? 'op-topic' : undefined);
      expect(context.oidcAuth?.device_exec_operation_id).toBe(purpose ? 'op-device' : undefined);
      expect(context.oidcAuth?.device_exec_workspace_id).toBe(purpose ? 'ws-device' : undefined);
    }
  });

  it('should carry oidcClientId from the validated OIDC JWT', async () => {
    mockValidateOIDCJWT.mockResolvedValueOnce({
      clientId: 'lca_dev_app_1',
      tokenData: { client_id: 'lca_dev_app_1', sub: 'oidc-user' },
      userId: 'oidc-user',
    });

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: { 'Oidc-Auth': 'oidc-token' },
    });

    const context = await createLambdaContext(request);

    expect(context.oidcClientId).toBe('lca_dev_app_1');
  });

  it('should leave oidcClientId undefined when the JWT has no client_id', async () => {
    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: { 'Oidc-Auth': 'oidc-token' },
    });

    const context = await createLambdaContext(request);

    expect(context.oidcClientId).toBeUndefined();
  });

  it('should reject inactive OIDC auth without falling back to session', async () => {
    const inactiveError = new Error('OIDC user is no longer active');
    mockAssertOIDCUserActive.mockRejectedValueOnce(inactiveError);
    mockIsOIDCUserInactiveError.mockReturnValueOnce(true);

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: { 'Oidc-Auth': 'oidc-token' },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBeNull();
    expect(context.oidcAuth).toBeUndefined();
    expect(mockValidateOIDCJWT).toHaveBeenCalledWith('oidc-token', { verifier: 'trpc' });
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  it('records jwt_expired in resHeaders when the OIDC JWT is expired and no session exists', async () => {
    const cause = Object.assign(new Error('"exp" claim timestamp check failed'), {
      code: 'ERR_JWT_EXPIRED',
    });
    mockValidateOIDCJWT.mockRejectedValueOnce(
      Object.assign(new Error('JWT token validation failed'), { cause }),
    );
    mockGetSession.mockResolvedValueOnce(null);

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: { 'Oidc-Auth': 'stale-token' },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBeUndefined();
    expect(context.resHeaders?.get(AUTH_FAILURE_HEADER)).toBe('jwt_expired');
  });

  it('does not record a failure when the session fallback authenticates the user', async () => {
    mockValidateOIDCJWT.mockRejectedValueOnce(new Error('JWT token validation failed'));

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: { 'Oidc-Auth': 'stale-token' },
    });

    const context = await createLambdaContext(request);

    expect(context.userId).toBe('session-user');
    expect(context.resHeaders?.get(AUTH_FAILURE_HEADER)).toBeNull();
  });

  it('records user_inactive for a banned OIDC user', async () => {
    mockAssertOIDCUserActive.mockRejectedValueOnce(new Error('OIDC user is no longer active'));
    mockIsOIDCUserInactiveError.mockReturnValueOnce(true);

    const request = createRouteRequest('https://example.com/trpc/lambda', {
      headers: { 'Oidc-Auth': 'oidc-token' },
    });

    const context = await createLambdaContext(request);

    expect(context.resHeaders?.get(AUTH_FAILURE_HEADER)).toBe('user_inactive');
  });

  it('records no_token when neither Oidc-Auth nor a session is present', async () => {
    mockGetSession.mockResolvedValueOnce(null);

    const context = await createLambdaContext(
      createRouteRequest('https://example.com/trpc/lambda'),
    );

    expect(context.userId).toBeUndefined();
    expect(context.resHeaders?.get(AUTH_FAILURE_HEADER)).toBe('no_token');
  });
});
