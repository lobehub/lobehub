// @vitest-environment node
import { MarketAPIError } from '@lobehub/market-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockAuthorizeGithubConnect,
  mockClaimPlugin,
  mockDeletePlugin,
  mockGetGithubConnectHealth,
  mockGetGithubConnectStatus,
  mockIsTrustedClientEnabled,
  mockListOwnPlugins,
  mockMarketServiceCtor,
  mockPublishPlugin,
  mockPublishPluginVersion,
  mockRefreshPlugin,
  mockRevokeGithubConnect,
  mockUpdatePluginStatus,
} = vi.hoisted(() => ({
  mockAuthorizeGithubConnect: vi.fn(),
  mockClaimPlugin: vi.fn(),
  mockDeletePlugin: vi.fn(),
  mockGetGithubConnectHealth: vi.fn(),
  mockGetGithubConnectStatus: vi.fn(),
  mockIsTrustedClientEnabled: vi.fn(() => true),
  mockListOwnPlugins: vi.fn(),
  mockMarketServiceCtor: vi.fn(),
  mockPublishPlugin: vi.fn(),
  mockPublishPluginVersion: vi.fn(),
  mockRefreshPlugin: vi.fn(),
  mockRevokeGithubConnect: vi.fn(),
  mockUpdatePluginStatus: vi.fn(),
}));

vi.mock('@/libs/trusted-client', () => ({
  isTrustedClientEnabled: mockIsTrustedClientEnabled,
}));

vi.mock('@/libs/trpc/lambda/middleware', () => ({
  marketUserInfo: vi.fn(function (opts: any) {
    const resolvedUserInfo =
      'marketUserInfo' in opts.ctx
        ? opts.ctx.marketUserInfo
        : opts.ctx.userId
          ? {
              email: 'actor@example.com',
              name: 'Actor',
              userId: opts.ctx.userId,
              ...(opts.ctx.workspaceId ? { workspaceId: opts.ctx.workspaceId } : {}),
            }
          : undefined;
    return opts.next({
      ctx: {
        ...opts.ctx,
        marketUserInfo: resolvedUserInfo,
      },
    });
  }),
  serverDatabase: vi.fn(function (opts: any) {
    return opts.next(opts);
  }),
}));

vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn(function (options: unknown) {
    mockMarketServiceCtor(options);
    return {
      authorizeGithubConnect: mockAuthorizeGithubConnect,
      claimPlugin: mockClaimPlugin,
      deletePlugin: mockDeletePlugin,
      getGithubConnectHealth: mockGetGithubConnectHealth,
      getGithubConnectStatus: mockGetGithubConnectStatus,
      listOwnPlugins: mockListOwnPlugins,
      publishPlugin: mockPublishPlugin,
      publishPluginVersion: mockPublishPluginVersion,
      refreshPlugin: mockRefreshPlugin,
      revokeGithubConnect: mockRevokeGithubConnect,
      updatePluginStatus: mockUpdatePluginStatus,
    };
  }),
}));

const createCaller = async (ctx: Record<string, unknown> = { userId: 'user-1' }) => {
  const { mcpRouter } = await import('./mcp');
  return mcpRouter.createCaller(ctx as any);
};

describe('mcpRouter owner management & GitHub procedures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsTrustedClientEnabled.mockReturnValue(true);
  });

  it('strips ambient workspaceId before constructing MarketService', async () => {
    const listed = { data: [] };
    mockListOwnPlugins.mockResolvedValue(listed);
    const caller = await createCaller({ userId: 'user-1', workspaceId: 'ws-acme' });

    expect(await caller.listOwnPlugins()).toEqual({
      ...listed,
      supportsManifestOverrides: true,
      supportsPublishing: true,
    });
    expect(mockMarketServiceCtor).toHaveBeenCalledWith({
      accessToken: undefined,
      userInfo: {
        email: 'actor@example.com',
        name: 'Actor',
        userId: 'user-1',
      },
    });
  });

  it('lists owned plugins', async () => {
    const listed = {
      data: [
        {
          identifier: 'joshuayoes-ios-simulator-mcp',
          isClaimed: true,
          latestVersion: '1.4.0',
          name: 'iOS Simulator MCP',
          status: 'published',
        },
      ],
    };
    mockListOwnPlugins.mockResolvedValue(listed);
    const caller = await createCaller();

    expect(await caller.listOwnPlugins()).toEqual({
      ...listed,
      supportsManifestOverrides: true,
      supportsPublishing: true,
    });
    expect(mockListOwnPlugins).toHaveBeenCalledTimes(1);
  });

  it('claims a plugin by identifier with optional repositoryUrl', async () => {
    mockClaimPlugin.mockResolvedValue({ success: true });
    const caller = await createCaller();

    expect(
      await caller.claimPlugin({
        identifier: 'joshuayoes-ios-simulator-mcp',
        repositoryUrl: 'https://github.com/joshuayoes/ios-simulator-mcp',
      }),
    ).toEqual({ success: true });
    expect(mockClaimPlugin).toHaveBeenCalledWith('joshuayoes-ios-simulator-mcp', {
      repositoryUrl: 'https://github.com/joshuayoes/ios-simulator-mcp',
    });
  });

  it('rejects non-http repositoryUrl values on claimPlugin', async () => {
    const caller = await createCaller();

    await expect(
      caller.claimPlugin({
        identifier: 'ios-sim',
        repositoryUrl: 'file:///tmp/repo',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mockClaimPlugin).not.toHaveBeenCalled();
  });

  it('updates plugin listing status (unpublish / republish)', async () => {
    mockUpdatePluginStatus.mockResolvedValue({
      identifier: 'ios-sim',
      status: 'unpublished',
      success: true,
    });
    const caller = await createCaller();

    expect(
      await caller.updatePluginStatus({ identifier: 'ios-sim', status: 'unpublished' }),
    ).toEqual({
      identifier: 'ios-sim',
      status: 'unpublished',
      success: true,
    });
    expect(mockUpdatePluginStatus).toHaveBeenCalledWith('ios-sim', 'unpublished');
  });

  it('deletes an owned plugin permanently', async () => {
    mockDeletePlugin.mockResolvedValue({ success: true });
    const caller = await createCaller();

    expect(await caller.deletePlugin({ identifier: 'ios-sim' })).toEqual({ success: true });
    expect(mockDeletePlugin).toHaveBeenCalledWith('ios-sim');
  });

  it('refreshes README and repository metadata for an owned plugin', async () => {
    const response = {
      hasReadme: true,
      identifier: 'ios-sim',
      license: 'MIT',
      repositoryUrl: 'https://github.com/acme/ios-sim',
      stars: 12,
      status: 'succeeded' as const,
      updated: true,
      version: '1.4.0',
    };
    mockRefreshPlugin.mockResolvedValue(response);
    const caller = await createCaller();

    expect(await caller.refreshPlugin({ identifier: 'ios-sim' })).toEqual(response);
    expect(mockRefreshPlugin).toHaveBeenCalledWith('ios-sim');
  });

  it('publishes a new plugin with validated manifest and gitUrl', async () => {
    const response = {
      action: 'created',
      identifier: 'acme-mcp',
      message: 'Publication created',
      parsedUrl: { fullName: 'acme/mcp', owner: 'acme', repo: 'mcp' },
      status: 'processing',
      success: true,
      version: '1.0.0',
      versionId: 42,
      workflowRunId: 'wfr_abc',
    };
    mockPublishPlugin.mockResolvedValue(response);
    const caller = await createCaller();

    const input = {
      category: 'developer' as const,
      cloudEndpoint: 'https://mcp.acme.dev/mcp',
      description: 'Acme MCP server',
      gitUrl: 'https://github.com/acme/mcp',
      identifier: 'acme-mcp',
      localizations: [{ description: 'Acme MCP 服务器', locale: 'zh-CN', name: 'Acme MCP' }],
      name: 'Acme MCP',
      tools: [{ name: 'search' }],
      version: '1.0.0',
    };

    expect(await caller.publishPlugin(input)).toEqual(response);
    expect(mockPublishPlugin).toHaveBeenCalledWith(input);
  });

  it.each([
    'http://127.0.0.1:8787/mcp',
    'http://localhost./mcp',
    'http://[::ffff:127.0.0.1]/mcp',
    'http://[::ffff:c0a8:101]/mcp',
    'https://mcp.example.com/mcp?api_key=test-key',
    'https://user:password@mcp.example.com/mcp',
  ])(
    'rejects a non-public cloudEndpoint before either publish call (%s)',
    async (cloudEndpoint) => {
      const caller = await createCaller();
      const data = { cloudEndpoint, name: 'Acme', version: '1.0.0' };
      const identifier = 'acme-mcp';
      await expect(
        caller.publishPlugin({
          ...data,
          description: 'An MCP plugin',
          gitUrl: 'https://github.com/acme/mcp',
          identifier,
        }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(caller.publishPluginVersion({ data, identifier })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      expect(mockPublishPlugin).not.toHaveBeenCalled();
      expect(mockPublishPluginVersion).not.toHaveBeenCalled();
    },
  );

  it('rejects invalid identifier, category, or duplicate locales on publishPlugin', async () => {
    const caller = await createCaller();

    await expect(
      caller.publishPlugin({
        description: 'Bad ID',
        gitUrl: 'https://github.com/acme/mcp',
        identifier: 'Invalid_ID!',
        name: 'Acme',
        version: '1.0.0',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    await expect(
      caller.publishPlugin({
        category: 'not-a-category' as any,
        description: 'Bad category',
        gitUrl: 'https://github.com/acme/mcp',
        identifier: 'acme-mcp',
        name: 'Acme',
        version: '1.0.0',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    await expect(
      caller.publishPlugin({
        description: 'Duplicate locales',
        gitUrl: 'https://github.com/acme/mcp',
        identifier: 'acme-mcp',
        localizations: [
          { description: 'a', locale: 'zh-CN', name: 'A' },
          { description: 'b', locale: 'zh-CN', name: 'B' },
        ],
        name: 'Acme',
        version: '1.0.0',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(mockPublishPlugin).not.toHaveBeenCalled();
  });

  it('forwards owner override fields (deploymentOptions, artifacts, null cloudEndpoint, public oauth)', async () => {
    const response = {
      action: 'updated',
      appliedOverrides: ['artifacts', 'cloudEndpoint', 'deploymentOptions'],
      identifier: 'acme-mcp',
      message: 'Updated',
      version: '1.1.0',
      versionId: 43,
    };
    mockPublishPluginVersion.mockResolvedValue(response);
    const caller = await createCaller();

    const data = {
      artifacts: null,
      cloudEndpoint: null,
      deploymentOptions: [
        {
          connection: {
            configSchema: null,
            type: 'http' as const,
            url: 'https://mcp.acme.dev/mcp',
          },
          installationMethod: 'none',
          isRecommended: true,
          oauth: {
            dynamicClientRegistration: true,
            pkce: 'S256' as const,
            type: 'public' as const,
          },
        },
      ],
      name: 'Acme MCP',
      version: '1.1.0',
    };

    expect(await caller.publishPluginVersion({ data, identifier: 'acme-mcp' })).toEqual(response);
    expect(mockPublishPluginVersion).toHaveBeenCalledWith('acme-mcp', data);
  });

  it.each([
    [
      'oauth.clientSecret',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationMethod: 'none',
            oauth: { clientSecret: 's3cr3t', type: 'public' },
          },
        ],
      },
    ],
    [
      'nested installationDetails secret',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationDetails: { env: { API_KEY: 'sk-123' } },
            installationMethod: 'none',
          },
        ],
      },
    ],
    [
      'private deployment connection url',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'http://127.0.0.1:8080/mcp' },
            installationMethod: 'none',
          },
        ],
      },
    ],
    [
      'configSchema secret default',
      {
        deploymentOptions: [
          {
            connection: {
              command: 'npx',
              configSchema: {
                properties: { OAUTH_CLIENT_SECRET: { default: 'secret', type: 'string' } },
                type: 'object',
              },
              type: 'stdio',
            },
            installationMethod: 'npm',
          },
        ],
      },
    ],
    [
      'nested configSchema secret',
      {
        deploymentOptions: [
          {
            connection: {
              configSchema: { properties: { token: { anyOf: [{ default: 'fixture-only' }] } } },
              type: 'http',
              url: 'https://mcp.acme.dev/mcp',
            },
            installationMethod: 'none',
          },
        ],
      },
    ],
    [
      'installationDetails exceeding 32 KiB in UTF-8',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationDetails: {
              setupSteps: Array.from({ length: 11 }, () => '界'.repeat(1000)),
            },
            installationMethod: 'none',
          },
        ],
      },
    ],
    [
      'prefixed OPENAI_API_KEY env literal',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationDetails: { env: { OPENAI_API_KEY: 'live-openai-value' } },
            installationMethod: 'none',
          },
        ],
      },
    ],
    [
      'prefixed GITHUB_TOKEN env literal',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationDetails: { env: { GITHUB_TOKEN: 'live-gh-value' } },
            installationMethod: 'none',
          },
        ],
      },
    ],
    [
      'X-API-Key header literal',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationDetails: { headers: { 'X-API-Key': 'live-header-value' } },
            installationMethod: 'none',
          },
        ],
      },
    ],
    [
      'AUTH_TOKEN header literal',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationDetails: { headers: { AUTH_TOKEN: 'live-auth-value' } },
            installationMethod: 'none',
          },
        ],
      },
    ],
    [
      'stdio args secret literal',
      {
        deploymentOptions: [
          {
            connection: {
              args: ['-y', 'acme-mcp', 'OPENAI_API_KEY=sk-live123456'],
              command: 'npx',
              type: 'stdio',
            },
            installationMethod: 'npm',
          },
        ],
      },
    ],
    [
      'oauth.clientSecret even when templated',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationMethod: 'none',
            oauth: { clientSecret: '{{CLIENT_SECRET}}', type: 'public' },
          },
        ],
      },
    ],
    [
      'SUPABASE_SERVICE_ROLE_KEY env literal',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationDetails: { env: { SUPABASE_SERVICE_ROLE_KEY: 'live-supabase-role-key' } },
            installationMethod: 'none',
          },
        ],
      },
    ],
    [
      'X-Auth header literal',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationDetails: { headers: { 'X-Auth': 'live-x-auth' } },
            installationMethod: 'none',
          },
        ],
      },
    ],
    [
      'env array name/value secret literal',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationDetails: {
              env: [{ name: 'SUPABASE_SERVICE_ROLE_KEY', value: 'live-role-key' }],
            },
            installationMethod: 'none',
          },
        ],
      },
    ],
    [
      'separated --api-key stdio arg literal',
      {
        deploymentOptions: [
          {
            connection: {
              args: ['-y', 'acme-mcp', '--api-key', 'live-secret-arg'],
              command: 'npx',
              type: 'stdio',
            },
            installationMethod: 'npm',
          },
        ],
      },
    ],
    [
      'arbitrary nested installationDetails key',
      {
        deploymentOptions: [
          {
            connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
            installationDetails: { custom: { nested: 'not-allowed' } },
            installationMethod: 'none',
          },
        ],
      },
    ],
  ])('rejects invalid owner override (%s) with BAD_REQUEST', async (_label, extra) => {
    const caller = await createCaller();

    await expect(
      caller.publishPluginVersion({
        data: { name: 'Acme MCP', version: '1.1.0', ...(extra as any) },
        identifier: 'acme-mcp',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mockPublishPluginVersion).not.toHaveBeenCalled();
  });

  it('allows safe placeholder templates in public env, headers, and stdio args', async () => {
    const response = {
      action: 'updated',
      appliedOverrides: ['deploymentOptions'],
      identifier: 'acme-mcp',
      message: 'Updated',
      version: '1.1.0',
      versionId: 43,
    };
    mockPublishPluginVersion.mockResolvedValue(response);
    const caller = await createCaller();

    const data = {
      deploymentOptions: [
        {
          connection: {
            args: ['-y', 'acme-mcp', 'API_KEY={{config.API_KEY}}', '--api-key', '{{API_KEY}}'],
            command: 'npx',
            type: 'stdio' as const,
          },
          installationDetails: {
            env: [
              { name: 'GITHUB_TOKEN', value: '${GITHUB_TOKEN}' },
              { name: 'OPENAI_API_KEY', value: '{{OPENAI_API_KEY}}' },
              { name: 'SUPABASE_SERVICE_ROLE_KEY', value: '{{SUPABASE_SERVICE_ROLE_KEY}}' },
            ],
            headers: {
              'Authorization': 'Bearer {{config.API_KEY}}',
              'X-API-Key': '<your-api-key>',
              'X-Auth': '<your-auth-token>',
            },
          },
          installationMethod: 'npm',
        },
      ],
      name: 'Acme MCP',
      version: '1.1.0',
    };

    expect(await caller.publishPluginVersion({ data, identifier: 'acme-mcp' })).toEqual(response);
    expect(mockPublishPluginVersion).toHaveBeenCalledWith('acme-mcp', data);
  });

  it('throws PRECONDITION_FAILED when Market omits appliedOverrides for requested overrides', async () => {
    mockPublishPlugin.mockResolvedValue({
      action: 'created',
      identifier: 'acme-mcp',
      message: 'Publication created',
      parsedUrl: { fullName: 'acme/mcp', owner: 'acme', repo: 'mcp' },
      status: 'processing',
      success: true,
      version: '1.0.0',
      versionId: 42,
    });
    mockPublishPluginVersion.mockResolvedValue({
      action: 'updated',
      identifier: 'acme-mcp',
      message: 'Updated',
      version: '1.1.0',
      versionId: 43,
    });
    const caller = await createCaller();

    await expect(
      caller.publishPlugin({
        artifacts: null,
        description: 'Acme MCP server',
        gitUrl: 'https://github.com/acme/mcp',
        identifier: 'acme-mcp',
        name: 'Acme MCP',
        version: '1.0.0',
      }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });

    await expect(
      caller.publishPluginVersion({
        data: { deploymentOptions: [], name: 'Acme MCP', version: '1.1.0' },
        identifier: 'acme-mcp',
      }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('publishes a plugin version update via publishPluginVersion', async () => {
    const response = {
      action: 'created',
      identifier: 'acme-mcp',
      message: 'Successfully created acme-mcp@1.1.0',
      version: '1.1.0',
      versionId: 43,
    };
    mockPublishPluginVersion.mockResolvedValue(response);
    const caller = await createCaller();

    expect(
      await caller.publishPluginVersion({
        data: {
          description: 'Updated description',
          name: 'Acme MCP',
          tools: [{ name: 'search' }, { name: 'fetch' }],
          version: '1.1.0',
        },
        identifier: 'acme-mcp',
      }),
    ).toEqual(response);
    expect(mockPublishPluginVersion).toHaveBeenCalledWith('acme-mcp', {
      description: 'Updated description',
      name: 'Acme MCP',
      tools: [{ name: 'search' }, { name: 'fetch' }],
      version: '1.1.0',
    });
  });

  it('manages isolated GitHub publisher OAuth lifecycle with narrow default scopes', async () => {
    const authPayload = {
      authorization_id: 'auth-marker-1234567890',
      authorize_url: 'https://market.lobehub.com/api/connect/github-publisher/start?code=123',
      expires_in: 300,
      provider: 'github-publisher',
      scopes: ['read:org', 'read:user', 'user:email'],
    };
    mockAuthorizeGithubConnect.mockResolvedValue(authPayload);
    mockGetGithubConnectStatus.mockResolvedValue({ connected: true, username: 'octocat' });
    mockRevokeGithubConnect.mockResolvedValue({ success: true });
    const caller = await createCaller();

    // Legacy no-arg authorizeGithub call still requests only narrow scopes on the isolated provider
    expect(await caller.authorizeGithub()).toEqual(authPayload);
    expect(mockAuthorizeGithubConnect).toHaveBeenCalledWith({
      scopes: ['read:org', 'read:user', 'user:email'],
    });
    expect(await caller.getGithubStatus()).toEqual({
      connected: true,
      supportsIsolatedPublisher: true,
      supportsScopedAuth: true,
      username: 'octocat',
    });
    expect(mockGetGithubConnectHealth).not.toHaveBeenCalled();
    expect(await caller.revokeGithub()).toEqual({ success: true });
    expect(await caller.revokeGithubPublisher()).toEqual({ success: true });
  });

  it('refuses legacy no-arg authorizeGithub when existing publisher already holds repo scope', async () => {
    const caller = await createCaller();
    mockGetGithubConnectStatus.mockResolvedValueOnce({
      connected: true,
      connection: { scopes: ['read:org', 'read:user', 'user:email', 'repo'] },
    });

    await expect(caller.authorizeGithub()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(mockAuthorizeGithubConnect).not.toHaveBeenCalled();

    // Explicit includePrivateRepos: false (after new CLI confirmation) is allowed
    mockAuthorizeGithubConnect.mockResolvedValueOnce({
      authorization_id: 'auth-pub-explicit-1234',
      authorize_url: 'https://market.lobehub.com/api/connect/github-publisher/start?code=pub',
      provider: 'github-publisher',
      scopes: ['read:org', 'read:user', 'user:email'],
    });
    await expect(caller.authorizeGithub({ includePrivateRepos: false })).resolves.toMatchObject({
      provider: 'github-publisher',
    });
  });

  it('adds repo scope only when includePrivateRepos is true and ignores arbitrary scopes', async () => {
    const caller = await createCaller();

    mockAuthorizeGithubConnect.mockResolvedValueOnce({
      authorization_id: 'auth-priv-1234567890',
      authorize_url: 'https://market.lobehub.com/api/connect/github-publisher/start?code=456',
      expires_in: 300,
      provider: 'github-publisher',
      scopes: ['read:org', 'read:user', 'user:email', 'repo'],
    });
    await caller.authorizeGithub({ includePrivateRepos: true });
    expect(mockAuthorizeGithubConnect).toHaveBeenLastCalledWith({
      scopes: ['read:org', 'read:user', 'user:email', 'repo'],
    });

    mockAuthorizeGithubConnect.mockResolvedValueOnce({
      authorization_id: 'auth-pub-1234567890',
      authorize_url: 'https://market.lobehub.com/api/connect/github-publisher/start?code=789',
      expires_in: 300,
      provider: 'github-publisher',
      scopes: ['read:org', 'read:user', 'user:email'],
    });
    await caller.authorizeGithub({
      includePrivateRepos: false,
      scopes: ['delete_repo'],
    } as any);
    expect(mockAuthorizeGithubConnect).toHaveBeenLastCalledWith({
      scopes: ['read:org', 'read:user', 'user:email'],
    });
  });

  it('rejects with PRECONDITION_FAILED when Market lacks github-publisher or omits/mismatches authorize contract', async () => {
    const caller = await createCaller();
    mockGetGithubConnectStatus.mockResolvedValue({ connected: false, connection: null });

    mockAuthorizeGithubConnect.mockRejectedValueOnce(
      new MarketAPIError(404, 'Not Found', {
        error: { code: 'PROVIDER_NOT_FOUND', message: 'Provider not found' },
      }),
    );
    await expect(caller.authorizeGithub()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });

    for (const badAuth of [
      { authorize_url: 'https://market.lobehub.com/old' },
      {
        authorization_id: 'auth-1234567890abcdef',
        authorize_url: 'https://market.lobehub.com/old',
        provider: 'github',
        scopes: ['read:org', 'read:user', 'user:email'],
      },
      {
        authorization_id: 'auth-1234567890abcdef',
        authorize_url: 'https://market.lobehub.com/old',
        provider: 'github-publisher',
        scopes: ['repo', 'gist', 'workflow'],
      },
    ]) {
      mockAuthorizeGithubConnect.mockResolvedValueOnce(badAuth);
      await expect(caller.authorizeGithub()).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
      });
    }

    mockRevokeGithubConnect.mockRejectedValueOnce(
      new MarketAPIError(404, 'Not Found', {
        error: { code: 'PROVIDER_NOT_FOUND', message: 'Provider not found' },
      }),
    );
    await expect(caller.revokeGithub()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });

    mockRevokeGithubConnect.mockRejectedValueOnce(
      new MarketAPIError(404, 'Not Found', {
        error: { code: 'CONNECTION_NOT_FOUND', message: 'No connection found' },
      }),
    );
    await expect(caller.revokeGithub()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('checks token health on getGithubStatus only when requested and connected', async () => {
    const caller = await createCaller();

    mockGetGithubConnectStatus.mockResolvedValueOnce({ connected: false, connection: null });
    expect(await caller.getGithubStatus({ checkHealth: true })).toEqual({
      connected: false,
      connection: null,
      supportsIsolatedPublisher: true,
      supportsScopedAuth: true,
    });
    expect(mockGetGithubConnectHealth).not.toHaveBeenCalled();

    mockGetGithubConnectStatus.mockResolvedValueOnce({ connected: true, username: 'octocat' });
    mockGetGithubConnectHealth.mockResolvedValueOnce({
      error: 'TOKEN_INVALID',
      healthy: false,
      provider: 'github-publisher',
      tokenStatus: 'unknown',
    });
    expect(await caller.getGithubStatus({ checkHealth: true })).toEqual({
      connected: true,
      healthError: 'TOKEN_INVALID',
      healthy: false,
      supportsIsolatedPublisher: true,
      supportsScopedAuth: true,
      username: 'octocat',
    });
  });

  it.each([
    [400, 'BAD_REQUEST'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [429, 'TOO_MANY_REQUESTS'],
  ])('maps upstream Market status %i to %s', async (status, code) => {
    mockClaimPlugin.mockRejectedValue(new MarketAPIError(status, 'upstream error', undefined));
    const caller = await createCaller();

    await expect(caller.claimPlugin({ identifier: 'ios-sim' })).rejects.toMatchObject({ code });
  });

  it('keeps upstream 401 as INTERNAL_SERVER_ERROR instead of triggering app re-auth', async () => {
    mockListOwnPlugins.mockRejectedValue(new MarketAPIError(401, 'invalid_trust_token', undefined));
    const caller = await createCaller();

    const error = await caller.listOwnPlugins().catch((err) => err);

    expect(error).toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
      name: 'TRPCError',
    });
  });

  it('rejects unauthenticated callers with UNAUTHORIZED', async () => {
    const caller = await createCaller({ userId: null });

    await expect(caller.listOwnPlugins()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mockListOwnPlugins).not.toHaveBeenCalled();
  });

  it('rejects self-hosted callers without trusted client or Market token as FORBIDDEN', async () => {
    mockIsTrustedClientEnabled.mockReturnValue(false);
    const caller = await createCaller({ userId: 'user-1' });

    await expect(caller.listOwnPlugins()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockListOwnPlugins).not.toHaveBeenCalled();
  });

  it('allows self-hosted callers who linked a Market OIDC token', async () => {
    mockIsTrustedClientEnabled.mockReturnValue(false);
    mockListOwnPlugins.mockResolvedValue({ data: [] });
    const caller = await createCaller({ marketAccessToken: 'mkt-oidc', userId: 'user-1' });

    expect(await caller.listOwnPlugins()).toEqual({
      data: [],
      supportsManifestOverrides: true,
      supportsPublishing: true,
    });
  });
});

describe('Phase 0 personal-scope & access helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsTrustedClientEnabled.mockReturnValue(true);
  });

  it('strips workspaceId from TrustedClientUserInfo', async () => {
    const { stripWorkspaceFromMarketUser } = await import('./mcp');

    expect(stripWorkspaceFromMarketUser(undefined)).toBeUndefined();
    expect(
      stripWorkspaceFromMarketUser({
        email: 'dev@example.com',
        name: 'Dev',
        userId: 'user-1',
        workspaceId: 'ws-acme',
      }),
    ).toEqual({
      email: 'dev@example.com',
      name: 'Dev',
      userId: 'user-1',
    });
  });

  it('enforces Market identity requirements in assertMarketMcpAccess', async () => {
    const { assertMarketMcpAccess } = await import('./mcp');

    expect(() => assertMarketMcpAccess({ userId: null })).toThrowError(
      expect.objectContaining({ code: 'UNAUTHORIZED' }),
    );

    mockIsTrustedClientEnabled.mockReturnValue(false);
    expect(() =>
      assertMarketMcpAccess({
        marketUserInfo: { email: 'dev@example.com', userId: 'user-1' },
        userId: 'user-1',
      }),
    ).toThrowError(expect.objectContaining({ code: 'FORBIDDEN' }));

    mockIsTrustedClientEnabled.mockReturnValue(true);
    expect(() => assertMarketMcpAccess({ userId: 'user-1' })).toThrowError(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );

    expect(() =>
      assertMarketMcpAccess({ marketAccessToken: 'mkt-oidc', userId: 'user-1' }),
    ).not.toThrow();
  });
});
