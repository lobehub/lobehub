// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConnectorModel } from '@/database/models/connector';
import { ConnectorLinkModel } from '@/database/models/connectorLink';
import { ConnectorToolModel } from '@/database/models/connectorTool';

import { connectorRouter } from '../connector';

const mocks = vi.hoisted(() => ({
  authEnv: {} as { CONNECTOR_OAUTH_URL?: string },
  saveState: vi.fn(),
}));

vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/connector', () => ({ ConnectorModel: vi.fn() }));
vi.mock('@/database/models/connectorLink', () => ({
  ConnectorLinkModel: vi.fn(function () {
    return { listByConnectorIds: vi.fn().mockResolvedValue([]) };
  }),
}));
vi.mock('@/database/models/connectorTool', () => ({ ConnectorToolModel: vi.fn() }));
vi.mock('@/database/models/plugin', () => ({ PluginModel: vi.fn() }));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => ({}) },
}));
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) =>
    opts.next({ ctx: { ...opts.ctx, serverDB: opts.ctx.serverDB ?? {} } }),
}));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.example.com' } }));
vi.mock('@/envs/auth', () => ({ authEnv: mocks.authEnv }));
vi.mock('@/server/services/connector/stateStore', () => ({
  generateConnectorOAuthState: () => 'state-1',
  saveConnectorOAuthState: mocks.saveState,
}));
// The authorization server below is a stubbed global fetch; the SSRF boundary
// is covered by oauth.network.test.ts.
vi.mock('@lobechat/ssrf-safe-fetch', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ssrfSafeFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));

const CONNECTOR_ID = '9f1f6f30-0000-4000-8000-000000000003';
const METADATA_URL = 'https://app.example.com/oauth/connector/client-metadata.json';

/** Authorization server co-located with the MCP server, advertising `metadata`. */
const stubAuthorizationServer = (
  metadata: Record<string, unknown>,
  resource?: { challengeScope?: string; scopes?: string[] },
  authorize?: (url: URL) => Response | Promise<Response>,
) => {
  const registrations: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      if (resource && href === 'https://mcp.example.com/mcp') {
        return new Response(null, {
          headers: {
            'WWW-Authenticate': `Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"${resource.challengeScope === undefined ? '' : `, scope="${resource.challengeScope}"`}`,
          },
          status: 401,
        });
      }
      if (resource && href === 'https://mcp.example.com/.well-known/oauth-protected-resource') {
        return Response.json({
          authorization_servers: ['https://mcp.example.com/'],
          resource: 'https://mcp.example.com/mcp',
          scopes_supported: resource.scopes,
        });
      }
      if (href === 'https://mcp.example.com/.well-known/oauth-authorization-server') {
        return Response.json({
          authorization_endpoint: 'https://mcp.example.com/authorize',
          code_challenge_methods_supported: ['S256'],
          issuer: 'https://mcp.example.com/',
          response_types_supported: ['code'],
          token_endpoint: 'https://mcp.example.com/token',
          ...metadata,
        });
      }
      if (authorize && href.startsWith('https://mcp.example.com/authorize?'))
        return authorize(new URL(href));
      if (href === 'https://mcp.example.com/register') {
        registrations.push(JSON.parse(String(init?.body)));
        return Response.json({ client_id: 'dcr-client', redirect_uris: [] }, { status: 201 });
      }
      return new Response(null, { status: 404 });
    }),
  );
  return registrations;
};

describe('connectorRouter.startOAuth client registration', () => {
  let connectorModelMock: any;
  const startOAuth = () =>
    connectorRouter
      .createCaller({ serverDB: {}, userId: 'me' } as any)
      .startOAuth({ id: CONNECTOR_ID });

  beforeEach(() => {
    vi.clearAllMocks();
    connectorModelMock = {
      findById: vi.fn().mockResolvedValue({
        id: CONNECTOR_ID,
        mcpServerUrl: 'https://mcp.example.com/mcp',
        oidcConfig: { scheme: 'dcr' },
        userId: 'me',
      }),
      update: vi.fn(),
    };
    vi.mocked(ConnectorModel).mockImplementation(function () {
      return connectorModelMock;
    });
    vi.mocked(ConnectorToolModel).mockImplementation(function () {
      return {} as any;
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('authorizes with the client metadata URL when the server supports CIMD but not DCR', async () => {
    // Regression: without a registration endpoint this failed with
    // "This server does not support dynamic registration".
    const registrations = stubAuthorizationServer({ client_id_metadata_document_supported: true });

    const { authorizationUrl } = await startOAuth();

    expect(new URL(authorizationUrl).searchParams.get('client_id')).toBe(METADATA_URL);
    expect(registrations).toHaveLength(0);
    expect(connectorModelMock.update).toHaveBeenCalledWith(CONNECTOR_ID, {
      oidcConfig: expect.objectContaining({
        clientId: METADATA_URL,
        scheme: 'client_id_metadata_document',
        tokenEndpointAuthMethod: 'none',
      }),
    });
  });

  it('prefers CIMD over DCR when the server supports both', async () => {
    const registrations = stubAuthorizationServer({
      client_id_metadata_document_supported: true,
      registration_endpoint: 'https://mcp.example.com/register',
    });

    const { authorizationUrl } = await startOAuth();

    expect(new URL(authorizationUrl).searchParams.get('client_id')).toBe(METADATA_URL);
    expect(registrations).toHaveLength(0);
  });

  it('keeps dynamic registration for servers without CIMD support', async () => {
    const registrations = stubAuthorizationServer({
      registration_endpoint: 'https://mcp.example.com/register',
    });

    const { authorizationUrl } = await startOAuth();

    expect(new URL(authorizationUrl).searchParams.get('client_id')).toBe('dcr-client');
    expect(registrations).toHaveLength(1);
    expect(connectorModelMock.update).toHaveBeenCalledWith(CONNECTOR_ID, {
      oidcConfig: expect.objectContaining({ clientId: 'dcr-client', scheme: 'dcr' }),
    });
  });

  it('reports a server that offers no way to identify the client as a bad request', async () => {
    stubAuthorizationServer({});

    await expect(startOAuth()).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('neither Client ID Metadata Documents nor dynamic'),
    });
  });

  const vercelScopes = ['openid', 'email', 'profile', 'offline_access', 'ema_issuer:manage'];
  const vercelMetadata = {
    client_id_metadata_document_supported: true,
    scopes_supported: vercelScopes,
  };

  it('requests resource scopes plus offline access and consent for Vercel-shaped metadata', async () => {
    stubAuthorizationServer(vercelMetadata, { scopes: ['openid'] });

    const url = new URL((await startOAuth()).authorizationUrl);

    expect(url.searchParams.get('scope')).toBe('openid offline_access profile email');
    expect(url.searchParams.get('prompt')).toBe('consent');
  });

  it('prefers the WWW-Authenticate scope over resource metadata', async () => {
    stubAuthorizationServer(vercelMetadata, {
      challengeScope: 'tools:read tools:write',
      scopes: ['openid'],
    });

    const url = new URL((await startOAuth()).authorizationUrl);

    expect(url.searchParams.get('scope')).toBe(
      'tools:read tools:write offline_access openid profile email',
    );
  });

  it.each([undefined, {}])(
    'keeps the AS scope fallback when PRM has no scopes (%j)',
    async (prm) => {
      stubAuthorizationServer(vercelMetadata, prm);

      const url = new URL((await startOAuth()).authorizationUrl);

      expect(url.searchParams.get('scope')).toBe(vercelScopes.join(' '));
      expect(url.searchParams.get('prompt')).toBe('consent');
    },
  );

  it('keeps configured scopes ahead of challenge and resource metadata', async () => {
    stubAuthorizationServer(vercelMetadata, {
      challengeScope: 'challenged:read',
      scopes: ['openid'],
    });
    connectorModelMock.findById.mockResolvedValue({
      id: CONNECTOR_ID,
      mcpServerUrl: 'https://mcp.example.com/mcp',
      oidcConfig: { scheme: 'dcr', scopes: ['custom:read'] },
      userId: 'me',
    });

    const url = new URL((await startOAuth()).authorizationUrl);

    expect(url.searchParams.get('scope')).toBe('custom:read');
    expect(url.searchParams.has('prompt')).toBe(false);
    expect(connectorModelMock.update).toHaveBeenCalledWith(CONNECTOR_ID, {
      oidcConfig: expect.objectContaining({ scopes: ['custom:read'] }),
    });
  });

  it('keeps previously saved scopes and writes them back unchanged', async () => {
    stubAuthorizationServer(vercelMetadata, { scopes: ['openid'] });
    connectorModelMock.findById.mockResolvedValue({
      id: CONNECTOR_ID,
      mcpServerUrl: 'https://mcp.example.com/mcp',
      oidcConfig: {
        authorizationEndpoint: 'https://mcp.example.com/authorize',
        clientId: METADATA_URL,
        scheme: 'client_id_metadata_document',
        scopes: vercelScopes,
      },
      userId: 'me',
    });

    const url = new URL((await startOAuth()).authorizationUrl);

    expect(url.searchParams.get('scope')).toBe(vercelScopes.join(' '));
    expect(connectorModelMock.update).toHaveBeenCalledWith(CONNECTOR_ID, {
      oidcConfig: expect.objectContaining({ scopes: vercelScopes }),
    });
  });

  it('keeps a pre-registered client secret away from an authorization server it was not set up with', async () => {
    stubAuthorizationServer({}, { scopes: ['read'] });
    connectorModelMock.findById.mockResolvedValue({
      id: CONNECTOR_ID,
      mcpServerUrl: 'https://mcp.example.com/mcp',
      oidcConfig: {
        clientId: 'mine',
        clientSecret: 'secret',
        issuer: 'https://login.provider.example/',
        scheme: 'pre_registration',
      },
      userId: 'me',
    });

    await expect(startOAuth()).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('different OAuth authorization server'),
    });
    expect(connectorModelMock.update).not.toHaveBeenCalled();
    expect(mocks.saveState).not.toHaveBeenCalled();
  });

  it('authorizes a pre-registered client with the authorization server it was set up with', async () => {
    stubAuthorizationServer({}, { scopes: ['read'] });
    connectorModelMock.findById.mockResolvedValue({
      id: CONNECTOR_ID,
      mcpServerUrl: 'https://mcp.example.com/mcp',
      oidcConfig: {
        clientId: 'mine',
        clientSecret: 'secret',
        issuer: 'https://mcp.example.com',
        scheme: 'pre_registration',
      },
      userId: 'me',
    });

    const url = new URL((await startOAuth()).authorizationUrl);

    expect(url.searchParams.get('client_id')).toBe('mine');
    expect(mocks.saveState).toHaveBeenCalledWith(
      'state-1',
      expect.objectContaining({ authorizationServerUrl: 'https://mcp.example.com/' }),
    );
  });

  it('does not request offline access or consent when the AS does not advertise it', async () => {
    stubAuthorizationServer(
      { ...vercelMetadata, scopes_supported: ['openid'] },
      { scopes: ['openid'] },
    );

    const url = new URL((await startOAuth()).authorizationUrl);

    expect(url.searchParams.get('scope')).toBe('openid');
    expect(url.searchParams.has('prompt')).toBe(false);
  });

  it('omits scope and consent when no source advertises scopes', async () => {
    stubAuthorizationServer({ client_id_metadata_document_supported: true });

    const url = new URL((await startOAuth()).authorizationUrl);

    expect(url.searchParams.has('scope')).toBe(false);
    expect(url.searchParams.has('prompt')).toBe(false);
  });

  it('omits scope from dynamic registration when no source advertises scopes', async () => {
    const registrations = stubAuthorizationServer({
      registration_endpoint: 'https://mcp.example.com/register',
    });

    await startOAuth();

    expect(registrations).toHaveLength(1);
    expect(registrations[0]).not.toHaveProperty('scope');
  });
  it('merges select_account with SDK consent only when the AS advertises it for a new account', async () => {
    stubAuthorizationServer(
      { ...vercelMetadata, prompt_values_supported: ['select_account', 'consent'] },
      { scopes: ['tools'] },
    );
    connectorModelMock.findById.mockResolvedValue({
      id: CONNECTOR_ID,
      userId: 'me',
      sourceType: 'custom',
      mcpConnectionType: 'http',
      mcpServerUrl: 'https://mcp.example.com/mcp',
      oidcConfig: { scheme: 'dcr' },
    });
    const result = await connectorRouter
      .createCaller({ serverDB: {}, userId: 'me' } as any)
      .startOAuth({ id: CONNECTOR_ID, link: { mode: 'add' } });
    expect(new URL(result.authorizationUrl).searchParams.get('prompt')).toBe(
      'consent select_account',
    );
    expect(mocks.saveState.mock.calls.at(-1)?.[1].linkTarget).toEqual({ kind: 'new' });
  });

  describe('when the AS advertises select_account', () => {
    const redirectTo = (location: string) =>
      new Response(null, { headers: { location }, status: 302 });
    /** better-auth's provider without an account picker: an error page of its own. */
    const refuseSelectAccount = (url: URL) =>
      url.searchParams.get('prompt')?.includes('select_account')
        ? redirectTo(
            'https://mcp.example.com/error?error=unsupported_prompt_select_account&error_description=unsupported+prompt+type',
          )
        : redirectTo(`/login${url.search}`);
    const connect = async (
      authorize: (url: URL) => Response | Promise<Response>,
      { links = [], prompts = ['login', 'consent', 'select_account'] as string[] } = {} as {
        links?: { id: string; userConnectorId: string }[];
        prompts?: string[];
      },
    ) => {
      stubAuthorizationServer(
        { ...vercelMetadata, prompt_values_supported: prompts },
        { scopes: ['tools'] },
        authorize,
      );
      connectorModelMock.findById.mockResolvedValue({
        id: CONNECTOR_ID,
        mcpConnectionType: 'http',
        mcpServerUrl: 'https://mcp.example.com/mcp',
        oidcConfig: { scheme: 'dcr' },
        sourceType: 'custom',
        userId: 'me',
      });
      vi.mocked(ConnectorLinkModel).mockImplementationOnce(function () {
        return { listByConnectorIds: async () => links } as any;
      });
      const { authorizationUrl } = await connectorRouter
        .createCaller({ serverDB: {}, userId: 'me' } as any)
        .startOAuth({ id: CONNECTOR_ID, ...(links.length && { link: { mode: 'add' } }) });
      return new URL(authorizationUrl).searchParams;
    };
    const existingLinks = [{ id: 'lnk_first', userConnectorId: CONNECTOR_ID }];

    it('drops it when the AS sends it to an error page', async () => {
      // Regression: Glasser stranded the user on its error page, the callback
      // never ran and the connector stayed disconnected.
      const params = await connect(refuseSelectAccount);

      expect(params.get('prompt')).toBe('consent');
      expect(params.get('state')).toBe('state-1');
    });

    it('drops it when the AS answers with 400', async () => {
      const params = await connect(() => new Response('unsupported prompt', { status: 400 }));

      expect(params.get('prompt')).toBe('consent');
    });

    it('forces a login instead when a further account is added', async () => {
      const params = await connect(refuseSelectAccount, { links: existingLinks });

      expect(params.get('prompt')).toBe('consent login');
    });

    it('does not force a login the AS does not advertise', async () => {
      const params = await connect(refuseSelectAccount, {
        links: existingLinks,
        prompts: ['select_account'],
      });

      expect(params.get('prompt')).toBe('consent');
    });

    it.each([
      ['goes on to its login page', async (url: URL) => redirectTo(`/login${url.search}`)],
      ['blocks the probe', async () => new Response(null, { status: 403 })],
      [
        'cannot be probed',
        async () => {
          throw new Error('timeout');
        },
      ],
    ])('keeps it when the AS %s', async (_, authorize) => {
      const params = await connect(authorize);

      expect(params.get('prompt')).toBe('consent select_account');
    });

    it('never sends the real state with the probe', async () => {
      const probed: (string | null)[] = [];
      await connect((url) => {
        probed.push(url.searchParams.get('state'));
        return redirectTo('/login');
      });

      expect(probed).toHaveLength(1);
      expect(probed[0]).not.toBe('state-1');
    });
  });

  it('keeps only an in-app return path in the OAuth state', async () => {
    stubAuthorizationServer({ registration_endpoint: 'https://mcp.example.com/register' });
    const caller = connectorRouter.createCaller({ serverDB: {}, userId: 'me' } as any);

    await caller.startOAuth({ id: CONNECTOR_ID, returnTo: '/settings/connector' });
    expect(mocks.saveState.mock.calls.at(-1)?.[1].returnTo).toBe('/settings/connector');

    for (const returnTo of ['https://evil.example/x', '//evil.example/x', '/\\evil.example']) {
      await caller.startOAuth({ id: CONNECTOR_ID, returnTo });
      expect(mocks.saveState.mock.calls.at(-1)?.[1].returnTo).toBeUndefined();
    }
  });

  it('adds an account to a marketplace connector', async () => {
    stubAuthorizationServer(vercelMetadata);
    connectorModelMock.findById.mockResolvedValue({
      id: CONNECTOR_ID,
      userId: 'me',
      sourceType: 'marketplace',
      mcpConnectionType: 'http',
      mcpServerUrl: 'https://mcp.example.com/mcp',
    });
    const caller = connectorRouter.createCaller({ serverDB: {}, userId: 'me' } as any);
    await caller.startOAuth({ id: CONNECTOR_ID, link: { mode: 'add' } });
    expect(mocks.saveState.mock.calls.at(-1)?.[1].linkTarget).toEqual({ kind: 'new' });
  });

  it('rejects add on a builtin connector and reauthorization of an unknown account', async () => {
    connectorModelMock.findById.mockResolvedValue({
      id: CONNECTOR_ID,
      userId: 'me',
      sourceType: 'builtin',
      mcpConnectionType: 'http',
      mcpServerUrl: 'https://mcp.example.com/mcp',
    });
    const caller = connectorRouter.createCaller({ serverDB: {}, userId: 'me' } as any);
    await expect(
      caller.startOAuth({ id: CONNECTOR_ID, link: { mode: 'add' } }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(
      caller.startOAuth({ id: CONNECTOR_ID, link: { mode: 'reauthorize', linkId: 'missing' } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('lets the signed-in identity decide among several accounts, unless one is targeted', async () => {
    stubAuthorizationServer(vercelMetadata);
    vi.mocked(ConnectorLinkModel).mockImplementationOnce(function () {
      return {
        listByConnectorIds: async () => [
          { id: 'lnk_early', userConnectorId: CONNECTOR_ID },
          { id: 'lnk_late', userConnectorId: CONNECTOR_ID },
        ],
      } as any;
    });
    await startOAuth();
    // Never the earliest one: a third identity would overwrite its token.
    expect(mocks.saveState.mock.calls.at(-1)?.[1].linkTarget).toEqual({ kind: 'new' });
    vi.mocked(ConnectorLinkModel).mockImplementationOnce(function () {
      return {
        listByConnectorIds: async () => [{ id: 'lnk_only', userConnectorId: CONNECTOR_ID }],
      } as any;
    });
    await startOAuth();
    expect(mocks.saveState.mock.calls.at(-1)?.[1].linkTarget).toEqual({
      kind: 'existing',
      linkId: 'lnk_only',
    });
    vi.mocked(ConnectorLinkModel).mockImplementationOnce(function () {
      return {
        listByConnectorIds: async () => [
          { id: 'lnk_early', userConnectorId: CONNECTOR_ID },
          { id: 'lnk_late', userConnectorId: CONNECTOR_ID },
        ],
      } as any;
    });
    await connectorRouter
      .createCaller({ serverDB: {}, userId: 'me' } as any)
      .startOAuth({ id: CONNECTOR_ID, link: { mode: 'reauthorize', linkId: 'lnk_late' } });
    expect(mocks.saveState.mock.calls.at(-1)?.[1].linkTarget).toEqual({
      kind: 'existing',
      linkId: 'lnk_late',
    });
  });
});

describe('connectorRouter OAuth identity of new connectors', () => {
  const APP_CALLBACK = 'https://app.example.com/oauth/connector/callback';
  const identity = {
    clientMetadataUrl: 'https://id.example.com/connector/client-metadata.json',
    redirectUri: 'https://id.example.com/connector/callback',
  };
  let stored: Record<string, unknown>;
  const caller = () => connectorRouter.createCaller({ serverDB: {}, userId: 'me' } as any);
  const start = (acceptsCallbackUrl?: boolean) =>
    caller().startOAuth({ acceptsCallbackUrl, id: CONNECTOR_ID });
  const sent = async (acceptsCallbackUrl = true) => {
    const { authorizationUrl } = await start(acceptsCallbackUrl);
    const { searchParams } = new URL(authorizationUrl);
    return [searchParams.get('client_id'), searchParams.get('redirect_uri')];
  };

  beforeEach(() => {
    vi.clearAllMocks();
    stored = { scheme: 'dcr' };
    mocks.authEnv.CONNECTOR_OAUTH_URL = 'https://id.example.com/connector';
    vi.mocked(ConnectorModel).mockImplementation(function () {
      return {
        findById: vi.fn(async () => ({
          id: CONNECTOR_ID,
          mcpServerUrl: 'https://mcp.example.com/mcp',
          oidcConfig: stored,
          userId: 'me',
        })),
        update: vi.fn(async (_id: string, patch: any) => {
          stored = patch.oidcConfig;
        }),
      } as any;
    });
  });

  afterEach(() => {
    delete mocks.authEnv.CONNECTOR_OAUTH_URL;
    vi.unstubAllGlobals();
  });

  it('gives new connectors the configured identity, and leaves the others alone', async () => {
    stubAuthorizationServer({ client_id_metadata_document_supported: true });
    const configured = [identity.clientMetadataUrl, identity.redirectUri];
    const atAppUrl = [METADATA_URL, APP_CALLBACK];

    delete mocks.authEnv.CONNECTOR_OAUTH_URL;
    expect(await sent()).toEqual(atAppUrl);
    mocks.authEnv.CONNECTOR_OAUTH_URL = 'https://id.example.com/connector';
    expect(await sent()).toEqual(atAppUrl);

    stored = { scheme: 'dcr' };
    expect(await sent()).toEqual(configured);
    expect(await sent()).toEqual(configured);
  });

  it('registers the redirect URI it sends, and tells where the result comes from', async () => {
    const registrations = stubAuthorizationServer({
      registration_endpoint: 'https://mcp.example.com/register',
    });

    await expect(start(true)).resolves.toMatchObject({ callbackUrl: APP_CALLBACK });

    expect(registrations).toEqual([
      expect.objectContaining({ redirect_uris: [identity.redirectUri] }),
    ]);
    expect(stored).toMatchObject({ clientId: 'dcr-client', redirectUri: identity.redirectUri });
  });

  it('gives a caller that waits at the redirect URI the identity at APP_URL', async () => {
    stubAuthorizationServer({ client_id_metadata_document_supported: true });
    expect(await sent(false)).toEqual([METADATA_URL, APP_CALLBACK]);
  });

  it('asks such a caller to update for a connector that has the other identity', async () => {
    stubAuthorizationServer({ client_id_metadata_document_supported: true });
    await start(true);
    const before = stored;

    await expect(start()).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: expect.stringContaining('Update the app or reload the page'),
    });
    expect(stored).toBe(before);
  });

  it('shows the redirect URI that authorizing a pre-registered client sends', async () => {
    stubAuthorizationServer({});
    const { redirectUri } = await caller().getRedirectUri({ acceptsCallbackUrl: true });
    expect(redirectUri).toBe(identity.redirectUri);
    stored = { clientId: 'mine', redirectUri, scheme: 'pre_registration' };
    expect(await sent()).toEqual(['mine', redirectUri]);

    // Registered before the address was configured, through a caller that knew one address only.
    await expect(caller().getRedirectUri()).resolves.toEqual({ redirectUri: APP_CALLBACK });
    stored = { clientId: 'mine', scheme: 'pre_registration' };
    await expect(
      caller().getRedirectUri({ acceptsCallbackUrl: true, id: CONNECTOR_ID }),
    ).resolves.toEqual({ redirectUri: APP_CALLBACK });
    expect(await sent()).toEqual(['mine', APP_CALLBACK]);
  });
});
