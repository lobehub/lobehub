// @vitest-environment happy-dom
import { runInNewContext } from 'node:vm';

import { IssuerMismatchError } from '@modelcontextprotocol/client';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConnectorModel } from '@/database/models/connector';
import { ConnectorToolModel } from '@/database/models/connectorTool';

import { GET } from './route';

const {
  mockConsume,
  mockDiscover,
  mockExchange,
  mockFindById,
  mockSync,
  mockUpdate,
  mockListLinks,
  mockApplyAuthorization,
  mockRefresh,
} = vi.hoisted(() => ({
  mockConsume: vi.fn(),
  mockListLinks: vi.fn(),
  mockApplyAuthorization: vi.fn(),
  mockDiscover: vi.fn().mockResolvedValue({ token_endpoint: 'https://as/token' }),
  mockExchange: vi.fn(),
  mockFindById: vi.fn(),
  mockRefresh: vi.fn(),
  mockSync: vi.fn(),
  mockUpdate: vi.fn(),
}));

vi.mock('@/database/models/connectorLink', () => ({
  ConnectorLinkModel: vi.fn(function () {
    return { applyAuthorization: mockApplyAuthorization, listByConnectorIds: mockListLinks };
  }),
}));
vi.mock('@/server/services/connector/identity', () => ({
  resolveLinkIdentity: async () => undefined,
}));
vi.mock('@/database/server', () => ({ serverDB: {} }));
const appEnv = vi.hoisted(() => ({ APP_URL: 'https://app.example.com' }));
vi.mock('@/envs/app', () => ({ appEnv }));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: vi.fn().mockResolvedValue({}) },
}));
vi.mock('@/server/services/connector/oauth', () => ({
  discoverConnectorAuthorizationServerMetadata: mockDiscover,
  exchangeConnectorCode: mockExchange,
  isSameAuthorizationServer: (a: string, b: string) =>
    a.replace(/\/+$/, '') === b.replace(/\/+$/, ''),
  toClientInformation: (oidc: { clientId: string; clientSecret?: string }) => ({
    client_id: oidc.clientId,
    client_secret: oidc.clientSecret,
  }),
}));
vi.mock('@/server/services/connector/tokens', () => ({
  tokensToCredentials: vi
    .fn()
    .mockReturnValue({ credentials: { accessToken: 'tok', type: 'oauth2' }, tokenExpiresAt: null }),
}));
const { InactiveError, mockAssertActive, mockGetMember, mockGetSession, mockMemberManage } =
  vi.hoisted(() => ({
    InactiveError: class extends Error {},
    mockAssertActive: vi.fn(),
    mockGetMember: vi.fn(),
    mockGetSession: vi.fn(),
    mockMemberManage: vi.fn(),
  }));
const mockValidateJWT = vi.hoisted(() => vi.fn());
vi.mock('@/auth', () => ({ auth: { api: { getSession: mockGetSession } } }));
vi.mock('@/libs/oidc-provider/jwt', () => ({ validateOIDCJWT: mockValidateJWT }));
vi.mock('@/libs/oidc-provider/access-control', () => ({
  assertOIDCUserActive: mockAssertActive,
  isOIDCUserInactiveError: (error: unknown) => error instanceof InactiveError,
  revocableIssuedAt: (tokenData: { iat?: unknown; purpose?: unknown }) =>
    tokenData.purpose || typeof tokenData.iat !== 'number' ? undefined : tokenData.iat,
}));
vi.mock('@/database/models/workspace', () => ({
  WorkspaceModel: vi.fn(function () {
    return { getConnectorMemberManage: mockMemberManage };
  }),
}));
vi.mock('@/database/models/workspaceMember', () => ({
  WorkspaceMemberModel: vi.fn(function () {
    return { getMember: mockGetMember };
  }),
}));
const composio = vi.hoisted(() => ({ abandon: vi.fn(), finish: vi.fn(), readFlow: vi.fn() }));
vi.mock('@/server/services/composio/accounts', () => ({
  abandonComposioAccountFlow: composio.abandon,
  finishComposioAccountFlow: composio.finish,
}));
vi.mock('@/server/services/redis', () => ({
  redisService: { connectorOAuth: { readComposioFlow: composio.readFlow } },
}));
const mockSaveCompletion = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/connector/stateStore', () => ({
  consumeConnectorOAuthState: mockConsume,
  saveConnectorOAuthCompletion: mockSaveCompletion,
}));
vi.mock('@/database/models/connector', () => ({
  ConnectorModel: vi.fn(function () {
    return { findById: mockFindById, update: mockUpdate };
  }),
}));
vi.mock('@/database/models/connectorTool', () => ({
  ConnectorToolModel: vi.fn(function () {}),
}));
vi.mock('@/server/services/connector/sync', () => ({ syncConnectorToolsById: mockSync }));
// Renewal the route hands to after the response; tests run it when the response is out.
const scheduled = vi.hoisted(() => [] as Array<() => unknown>);
vi.mock('@/server/services/inboundWebhook/lifecycle', () => ({
  scheduleRefreshByConnector: (...args: unknown[]) => scheduled.push(() => mockRefresh(...args)),
}));
const runScheduled = async () => {
  for (const work of scheduled.splice(0)) await work();
};

const makeReq = (query = 'code=abc&state=xyz', headers: Record<string, string> = {}) =>
  ({
    headers: new Headers(headers),
    nextUrl: { pathname: '/oauth/connector/callback', searchParams: new URLSearchParams(query) },
  }) as any;

beforeEach(() => {
  vi.clearAllMocks();
  scheduled.length = 0;
  composio.readFlow.mockResolvedValue(null);
  mockListLinks.mockResolvedValue([]);
  mockApplyAuthorization
    .mockReset()
    .mockImplementation(async (_id, { target }) =>
      target.kind === 'existing'
        ? { linkId: target.linkId, outcome: 'reauthorized' }
        : { linkId: 'lnk_1', outcome: 'created' },
    );
  mockConsume.mockResolvedValue({
    authorizationServerUrl: 'https://as',
    codeVerifier: 'v',
    connectorId: 'c1',
    lobeUserId: 'u1',
  });
  mockFindById.mockResolvedValue({
    id: 'c1',
    mcpServerUrl: 'https://mcp.example.com',
    oidcConfig: {
      clientId: 'cid',
      redirectUri: 'https://app.example.com/oauth/connector/callback',
    },
  });
  mockUpdate.mockResolvedValue(undefined);
  mockRefresh.mockResolvedValue(undefined);
  mockSaveCompletion.mockResolvedValue(undefined);
  mockExchange.mockResolvedValue({ tokens: { access_token: 'tok' } });
  mockGetSession.mockResolvedValue({ user: { id: 'u1' } });
  mockGetMember.mockResolvedValue({ role: 'member' });
  mockMemberManage.mockResolvedValue('all_members');
  mockAssertActive.mockResolvedValue(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('connector OAuth callback account check', () => {
  const expectNothingStored = () => {
    expect(mockExchange).not.toHaveBeenCalled();
    expect(mockApplyAuthorization).not.toHaveBeenCalled();
    expect(mockSaveCompletion).not.toHaveBeenCalled();
  };

  it('refuses to finish an authorization started by another account', async () => {
    mockGetSession.mockResolvedValue({ user: { id: 'u2' } });

    const body = await (await GET(makeReq())).text();

    expect(body).toContain('Authorization failed.');
    expect(body).toContain('started by another LobeHub account');
    expectNothingStored();
  });

  it('asks a signed-out browser to sign in, keeping the state for a reload', async () => {
    mockGetSession.mockResolvedValue(null);

    const body = await (await GET(makeReq())).text();

    expect(body).toContain('Sign in to LobeHub in this browser');
    expect(mockConsume).not.toHaveBeenCalled();
    expectNothingStored();
  });

  it('accepts the desktop app access token for the account that started it', async () => {
    mockGetSession.mockResolvedValue(null);
    mockValidateJWT.mockResolvedValue({ tokenData: {}, userId: 'u1' });

    const body = await (await GET(makeReq(undefined, { 'Oidc-Auth': 'desktop-token' }))).text();

    expect(body).toContain('"success":true');
    expect(mockValidateJWT).toHaveBeenCalledWith('desktop-token', {
      pathname: '/oauth/connector/callback',
      verifier: 'connector-callback',
    });
    expect(mockAssertActive).toHaveBeenCalledWith({}, 'u1', { issuedAt: undefined });
  });

  it('rejects an access token of another account', async () => {
    mockValidateJWT.mockResolvedValue({ tokenData: {}, userId: 'u2' });

    const body = await (await GET(makeReq(undefined, { 'Oidc-Auth': 'other-token' }))).text();

    expect(body).toContain('started by another LobeHub account');
    expectNothingStored();
  });

  it.each([
    [
      'an invalid access token',
      () => mockValidateJWT.mockRejectedValue(new TRPCError({ code: 'UNAUTHORIZED' })),
    ],
    [
      'a purpose-scoped access token',
      () => mockValidateJWT.mockResolvedValue({ tokenData: { purpose: 'run' }, userId: 'u1' }),
    ],
    [
      'an access token of a banned user',
      () => {
        mockValidateJWT.mockResolvedValue({ tokenData: {}, userId: 'u1' });
        mockAssertActive.mockRejectedValue(new InactiveError('inactive'));
      },
    ],
  ])('does not fall back to the session for %s', async (_name, arrange) => {
    arrange();

    const body = await (await GET(makeReq(undefined, { 'Oidc-Auth': 'token' }))).text();

    expect(body).toContain('Sign in to LobeHub in this browser');
    expect(mockGetSession).not.toHaveBeenCalled();
    expectNothingStored();
  });

  it('reports a failed session lookup instead of asking to sign in', async () => {
    mockGetSession.mockRejectedValue(new Error('session store unavailable'));

    const body = await (await GET(makeReq())).text();

    expect(body).toContain('session store unavailable');
    expect(body).not.toContain('Sign in to LobeHub');
    expect(mockConsume).not.toHaveBeenCalled();
    expectNothingStored();
  });

  it('reports a server failure while checking the access token instead of asking to sign in', async () => {
    mockValidateJWT.mockRejectedValue(new Error('jwks unavailable'));

    const body = await (await GET(makeReq(undefined, { 'Oidc-Auth': 'token' }))).text();

    expect(body).toContain('jwks unavailable');
    expect(body).not.toContain('Sign in to LobeHub');
    expect(mockGetSession).not.toHaveBeenCalled();
    expectNothingStored();
  });

  describe('in a workspace', () => {
    beforeEach(() => {
      mockConsume.mockResolvedValue({
        authorizationServerUrl: 'https://as',
        codeVerifier: 'v',
        connectorId: 'c1',
        lobeUserId: 'u1',
        workspaceId: 'ws1',
      });
    });

    it.each([
      ['no longer a member', null, 'all_members'],
      ['now a viewer', { role: 'viewer' }, 'all_members'],
      ['a member after connectors became admins-only', { role: 'member' }, 'admins_only'],
    ])('refuses to store the authorization for a user %s', async (_name, member, manage) => {
      mockGetMember.mockResolvedValue(member);
      mockMemberManage.mockResolvedValue(manage);

      const body = await (await GET(makeReq())).text();

      expect(body).toContain('workspace_forbidden');
      expect(mockGetMember).toHaveBeenCalledWith('ws1', 'u1');
      expectNothingStored();
    });

    it.each([
      [{ role: 'member' }, 'all_members'],
      [{ role: 'admin' }, 'admins_only'],
    ])('stores it for %o while connectors are %s', async (member, manage) => {
      mockGetMember.mockResolvedValue(member);
      mockMemberManage.mockResolvedValue(manage);

      const body = await (await GET(makeReq())).text();

      expect(body).toContain('"success":true');
    });
  });
});

describe('connector OAuth callback', () => {
  it.each([true, false])(
    'delivers status with or without an opener (opener=%s)',
    async (hasOpener) => {
      mockSync.mockResolvedValue({ toolCount: 5 });
      const body = await (await GET(makeReq())).text();
      const postMessage = vi.fn();
      const openerPostMessage = vi.fn();
      const script = new DOMParser().parseFromString(body, 'text/html').querySelector('script');
      if (!script?.textContent) throw new Error('Missing callback status script');

      runInNewContext(script.textContent, {
        setTimeout: vi.fn(),
        window: {
          location: { origin: 'https://app.example.com' },
          opener: hasOpener ? { postMessage: openerPostMessage } : null,
          postMessage,
        },
      });

      const expected = {
        connectorId: 'c1',
        linkId: 'lnk_1',
        outcome: 'created',
        success: true,
        synced: true,
        type: 'lobe-connector-oauth',
      };
      expect(postMessage.mock.calls).toEqual([[expected, 'https://app.example.com']]);
      expect(openerPostMessage.mock.calls).toEqual(
        hasOpener ? [[expected, 'https://app.example.com']] : [],
      );
    },
  );

  it.each(['https://app.lobehub.com', 'https://lobehub.com'])(
    'reports to an opener on either official origin when APP_URL is %s',
    async (appUrl) => {
      const previous = appEnv.APP_URL;
      appEnv.APP_URL = appUrl;
      try {
        const body = await (await GET(makeReq())).text();
        const openerPostMessage = vi.fn();
        const script = new DOMParser().parseFromString(body, 'text/html').querySelector('script');
        if (!script?.textContent) throw new Error('Missing callback status script');

        runInNewContext(script.textContent, {
          setTimeout: vi.fn(),
          window: {
            location: { origin: appUrl },
            opener: { postMessage: openerPostMessage },
            postMessage: vi.fn(),
          },
        });

        expect(openerPostMessage.mock.calls.map(([, origin]) => origin).sort()).toEqual([
          'https://app.lobehub.com',
          'https://lobehub.com',
        ]);
      } finally {
        appEnv.APP_URL = previous;
      }
    },
  );

  it('reauthorizes the earliest link for a legacy OAuth state without linkTarget', async () => {
    mockListLinks.mockResolvedValue([
      { id: 'lnk_early', status: 'error' },
      { id: 'lnk_late', status: 'connected' },
    ]);
    const body = await (await GET(makeReq())).text();
    expect(body).toContain('"success":true');
    expect(body).toContain('"linkId":"lnk_early"');
    expect(body).toContain('"outcome":"reauthorized"');
  });

  it('creates the first account for a legacy OAuth state when no links exist', async () => {
    const body = await (await GET(makeReq())).text();
    expect(body).toContain('"linkId":"lnk_1"');
    expect(body).toContain('"outcome":"created"');
  });

  it('keeps an explicit new-account target even when older links exist', async () => {
    mockConsume.mockResolvedValue({
      authorizationServerUrl: 'https://as',
      codeVerifier: 'v',
      connectorId: 'c1',
      lobeUserId: 'u1',
      linkTarget: { kind: 'new' },
    });
    mockListLinks.mockResolvedValue([{ id: 'lnk_early' }]);
    const body = await (await GET(makeReq())).text();
    expect(body).toContain('"outcome":"created"');
  });

  // The record only serves a window that misses the callback's message
  it('reports a stored authorization as done though recording its outcome failed', async () => {
    mockSaveCompletion.mockRejectedValueOnce(new Error('redis down'));

    const body = await (await GET(makeReq())).text();

    expect(body).toContain('"success":true');
    expect(body).toContain('"outcome":"created"');
  });

  it('reports synced:false when auth succeeds but tool sync fails', async () => {
    mockSync.mockRejectedValue(new Error('mcp down'));

    const body = await (await GET(makeReq())).text();

    expect(body).toContain('"success":true');
    expect(body).toContain('"synced":false');
    await runScheduled();
    expect(mockRefresh).toHaveBeenCalledWith({}, { userId: 'u1', workspaceId: undefined }, 'c1');
  });

  it('reports synced:true when auth and tool sync both succeed', async () => {
    mockSync.mockResolvedValue({ toolCount: 5 });

    const body = await (await GET(makeReq())).text();

    expect(body).toContain('"success":true');
    expect(body).toContain('"synced":true');
  });

  // A connector set to connect through the device lists its tools on the
  // user's device, which the sync can only find with the database
  it('syncs with the database, so a device-routed connector can list on the device', async () => {
    mockSync.mockResolvedValue({ toolCount: 5 });
    const { serverDB } = await import('@/database/server');

    await GET(makeReq());

    expect(mockSync).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ serverDB, userId: 'u1' }),
      { linkId: 'lnk_1' },
    );
  });

  it('refreshes subscriptions after the response, once the authorization is stored and recorded', async () => {
    mockSync.mockResolvedValue({ toolCount: 5 });
    // A slow events server must not hold the popup's success page or its completion record.
    mockRefresh.mockImplementation(() => new Promise(() => {}));
    const body = await (await GET(makeReq())).text();

    expect(body).toContain('"success":true');
    expect(mockSaveCompletion).toHaveBeenCalledOnce();
    expect(mockRefresh).not.toHaveBeenCalled();
    void runScheduled();
    expect(mockRefresh).toHaveBeenCalledOnce();
    expect(mockRefresh).toHaveBeenCalledWith({}, { userId: 'u1', workspaceId: undefined }, 'c1');
    expect(mockApplyAuthorization.mock.invocationCallOrder[0]).toBeLessThan(
      mockRefresh.mock.invocationCallOrder[0],
    );
  });

  it('looks the connector up in the workspace it was started from', async () => {
    mockSync.mockResolvedValue({ toolCount: 5 });
    mockConsume.mockResolvedValue({
      authorizationServerUrl: 'https://as',
      codeVerifier: 'v',
      connectorId: 'c1',
      lobeUserId: 'u1',
      workspaceId: 'ws1',
    });

    const body = await (await GET(makeReq())).text();

    expect(body).toContain('"success":true');
    expect(ConnectorModel).toHaveBeenCalledWith({}, 'u1', 'ws1', {});
    expect(ConnectorToolModel).toHaveBeenCalledWith({}, 'u1', 'ws1');
    await runScheduled();
    expect(mockRefresh).toHaveBeenCalledWith({}, { userId: 'u1', workspaceId: 'ws1' }, 'c1');
  });

  it('keeps the failure page open and shows the escaped reason', async () => {
    mockFindById.mockResolvedValue(undefined);

    const body = await (await GET(makeReq())).text();

    expect(body).toContain('Authorization failed.');
    expect(body).toContain('>connector_not_found</p>');
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(body).not.toContain('window.close');
    expect(console.error).toHaveBeenCalled();
  });

  it('shows the provider error description without injecting markup', async () => {
    const body = await (
      await GET(makeReq('error=access_denied&error_description=%3Cimg%20src%3Dx%3E'))
    ).text();

    expect(body).toContain('access_denied: &lt;img src=x&gt;');
    expect(body).not.toContain('<img');
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it('remembers the client auth method that the token endpoint accepted', async () => {
    mockSync.mockResolvedValue({ toolCount: 1 });
    mockExchange.mockResolvedValue({
      authMethod: 'client_secret_post',
      tokens: { access_token: 'tok' },
    });

    await GET(makeReq());

    expect(mockUpdate).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({
        oidcConfig: expect.objectContaining({
          clientId: 'cid',
          tokenEndpointAuthMethod: 'client_secret_post',
        }),
      }),
    );
  });

  it('restarts a flow begun against an authorization server other than the saved one', async () => {
    mockFindById.mockResolvedValue({
      id: 'c1',
      mcpServerUrl: 'https://mcp.example.com',
      oidcConfig: {
        clientId: 'cid',
        clientSecret: 'secret',
        issuer: 'https://other-as',
        redirectUri: 'https://app.example.com/oauth/connector/callback',
      },
    });

    const body = await (await GET(makeReq())).text();

    expect(body).toContain('>connector_config_changed</p>');
    expect(mockDiscover).not.toHaveBeenCalled();
    expect(mockExchange).not.toHaveBeenCalled();
  });

  it('exchanges the code with the saved authorization server', async () => {
    mockFindById.mockResolvedValue({
      id: 'c1',
      mcpServerUrl: 'https://mcp.example.com',
      oidcConfig: {
        clientId: 'cid',
        clientSecret: 'secret',
        issuer: 'https://as/',
        redirectUri: 'https://app.example.com/oauth/connector/callback',
      },
    });

    const body = await (await GET(makeReq())).text();

    expect(body).toContain('"success":true');
    expect(mockExchange).toHaveBeenCalledWith(
      expect.objectContaining({ authorizationServerUrl: 'https://as' }),
    );
  });

  it('leaves the OIDC config alone when the first auth method worked', async () => {
    mockSync.mockResolvedValue({ toolCount: 1 });

    await GET(makeReq());

    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe('SDK v2 OAuth callback regressions', () => {
  it('passes iss from the callback to the code exchange', async () => {
    await GET(makeReq('code=abc&state=xyz&iss=https%3A%2F%2Fas'));
    expect(mockExchange).toHaveBeenCalledWith(expect.objectContaining({ iss: 'https://as' }));
  });
  it.each(['exchange', 'discovery'])(
    'redacts the untrusted issuer on %s failure',
    async (stage) => {
      const error = new IssuerMismatchError(
        'authorization_response',
        'https://as',
        'https://attacker.example/untrusted',
      );
      if (stage === 'exchange') mockExchange.mockRejectedValueOnce(error);
      else mockDiscover.mockRejectedValueOnce(error);
      const response = await GET(makeReq());
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(body).toContain('issuer_mismatch');
      expect(body).not.toContain('attacker.example');
      expect(mockUpdate).not.toHaveBeenCalled();
      expect(mockRefresh).not.toHaveBeenCalled();
    },
  );
  it('renders a failure page when discovery has a network error', async () => {
    mockDiscover.mockRejectedValueOnce(new TypeError('network unavailable'));
    const response = await GET(makeReq());
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Authorization failed.');
  });
});

describe('connector OAuth callback for a Composio account', () => {
  const flow = { connectedAccountId: 'ca_2', connectorId: 'c1', lobeUserId: 'u1' };
  const visit = async (query = 'state=xyz&status=success&connectedAccountId=ca_forged') =>
    (await GET(makeReq(query))).text();

  beforeEach(() => {
    composio.readFlow.mockResolvedValue(flow);
    composio.finish.mockReset().mockResolvedValue({
      connectorId: 'c1',
      linkId: 'lnk_2',
      outcome: 'created',
      status: 'finished',
    });
  });

  it('stores the account the flow was started for and reports it', async () => {
    const body = await visit();
    expect(body).toContain('"success":true');
    expect(body).toContain('"linkId":"lnk_2"');
    // The account comes from the flow, not from the address
    expect(composio.finish).toHaveBeenCalledWith({}, 'xyz', flow);
    expect(mockConsume).not.toHaveBeenCalled();
  });

  it.each([
    ['another account', { user: { id: 'u2' } }, 'started by another LobeHub account'],
    ['a signed-out browser', null, 'this browser is not signed in to LobeHub'],
  ])('ends the flow without storing anything for %s', async (_, session, message) => {
    mockGetSession.mockResolvedValue(session);
    expect(await visit()).toContain(message);
    expect(composio.finish).not.toHaveBeenCalled();
    expect(composio.abandon).toHaveBeenCalledWith({}, 'xyz', flow);
  });

  it('waits for Composio to report the account connected', async () => {
    vi.useFakeTimers();
    try {
      composio.finish.mockResolvedValueOnce({ status: 'pending' });
      const page = visit();
      await vi.advanceTimersByTimeAsync(1000);
      expect(await page).toContain('"success":true');
      expect(composio.finish).toHaveBeenCalledTimes(2);

      composio.finish.mockResolvedValue({ status: 'pending' });
      const never = visit();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await never).toContain('authorization_incomplete');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a sign-in Composio or the user ended', async () => {
    expect(await visit('state=xyz&status=failed')).toContain('authorization_failed');
    expect(composio.finish).not.toHaveBeenCalled();
    composio.finish.mockResolvedValue({ reason: 'connector_not_found', status: 'failed' });
    expect(await visit()).toContain('connector_not_found');
  });
});
