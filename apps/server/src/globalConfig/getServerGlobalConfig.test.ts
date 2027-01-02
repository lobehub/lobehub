import type * as BusinessConst from '@lobechat/business-const';
import { ModelProvider } from 'model-bank';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface CapturedProviderConfig {
  enabled?: boolean;
  enabledKey?: string;
  fetchOnClient?: boolean;
  modelListKey?: string;
  withDeploymentName?: boolean;
}

const mocks = vi.hoisted(() => ({
  genServerAiProvidersConfig: vi.fn(
    async (_specificConfig: Record<string, CapturedProviderConfig>) => ({}),
  ),
}));

interface MockGlobalConfigOptions {
  agentGatewayProtocol?: number;
  agentGatewayUrl?: string;
  appUrl?: string;
  authEnv?: { OIDC_PUBLIC_URL?: string; OIDC_SERVICE_URL?: string };
  edgeUrl?: string;
  enableAgentGateway?: boolean;
  enablePageCollab?: boolean;
  enableWorkspacePageCollab?: boolean;
  filesConfigEnv?: string;
  lobehubUrl?: string;
  toolNameMaxLengthEnv?: string;
}

const mockGlobalConfigDependencies = (
  enableBusinessFeatures: boolean,
  options: MockGlobalConfigOptions = {},
) => {
  vi.doMock('@lobechat/business-const', async (importOriginal) => ({
    ...(await importOriginal<typeof BusinessConst>()),
    ENABLE_BUSINESS_FEATURES: enableBusinessFeatures,
  }));

  vi.doMock('@/config/composio', () => ({
    composioEnv: {},
  }));

  vi.doMock('@/const/version', () => ({
    isDesktop: false,
  }));

  vi.doMock('@/envs/app', () => ({
    appEnv: {
      ...(options.agentGatewayProtocol === undefined
        ? {}
        : { AGENT_GATEWAY_PROTOCOL: options.agentGatewayProtocol }),
      ...(options.agentGatewayUrl ? { AGENT_GATEWAY_URL: options.agentGatewayUrl } : {}),
      ...(options.appUrl ? { APP_URL: options.appUrl } : {}),
      ...(options.edgeUrl ? { EDGE_URL: options.edgeUrl } : {}),
      ...(options.lobehubUrl ? { LOBEHUB_URL: options.lobehubUrl } : {}),
      ...(options.enableAgentGateway === undefined
        ? {}
        : { ENABLE_AGENT_GATEWAY: options.enableAgentGateway }),
      AGENT_GATEWAY_SERVICE_TOKEN: 'token',
      ENABLE_PAGE_COLLAB: options.enablePageCollab,
      ENABLE_WORKSPACE_PAGE_COLLAB: options.enableWorkspacePageCollab,
    },
    getAppConfig: vi.fn(() => ({
      DEFAULT_AGENT_CONFIG: '',
    })),
  }));

  vi.doMock('@/envs/auth', () => ({
    authEnv: {
      AUTH_DISABLE_EMAIL_PASSWORD: false,
      AUTH_EMAIL_VERIFICATION: false,
      AUTH_ENABLE_MAGIC_LINK: false,
      AUTH_SSO_PROVIDERS: '',
      ...options.authEnv,
    },
  }));

  vi.doMock('@/envs/file', () => ({
    fileEnv: {},
  }));

  vi.doMock('@/envs/image', () => ({
    imageEnv: {
      AI_IMAGE_DEFAULT_IMAGE_NUM: undefined,
    },
  }));

  vi.doMock('@/envs/knowledge', () => ({
    knowledgeEnv: {
      DEFAULT_FILES_CONFIG: options.filesConfigEnv,
    },
  }));

  vi.doMock('@/envs/langfuse', () => ({
    langfuseEnv: {
      ENABLE_LANGFUSE: false,
    },
  }));

  vi.doMock('@/envs/tools', () => ({
    toolsEnv: { TOOL_NAME_MAX_LENGTH: options.toolNameMaxLengthEnv },
  }));

  vi.doMock('@/libs/better-auth/utils/server', () => ({
    parseSSOProviders: vi.fn(() => []),
  }));

  vi.doMock('@/server/globalConfig/parseSystemAgent', () => ({
    parseSystemAgent: vi.fn(() => undefined),
  }));

  vi.doMock('@/utils/object', () => ({
    cleanObject: vi.fn((object) => object),
  }));

  vi.doMock('./genServerAiProviderConfig', () => ({
    genServerAiProvidersConfig: mocks.genServerAiProvidersConfig,
  }));

  vi.doMock('./parseDefaultAgent', () => ({
    parseAgentConfig: vi.fn(() => ({})),
  }));

  vi.doMock('./parseFilesConfig', () => ({
    parseFilesConfig: vi.fn((envString?: string) => {
      if (envString === 'invalid') throw new Error('Invalid environment variable format.');
      return envString ? { embeddingModel: { model: envString, provider: 'ollama' } } : {};
    }),
  }));

  vi.doMock('./parseMemoryExtractionConfig', () => ({
    getPublicMemoryExtractionConfig: vi.fn(() => ({})),
  }));
};

const loadCapturedProviderConfig = async (enableBusinessFeatures: boolean) => {
  vi.resetModules();
  mocks.genServerAiProvidersConfig.mockClear();
  mockGlobalConfigDependencies(enableBusinessFeatures);

  const { getServerGlobalConfig } = await import('./index');
  await getServerGlobalConfig();

  return mocks.genServerAiProvidersConfig.mock.calls[0][0] as Record<
    string,
    CapturedProviderConfig
  >;
};

const loadServerConfig = async (
  enableBusinessFeatures: boolean,
  options?: MockGlobalConfigOptions,
) => {
  vi.resetModules();
  mocks.genServerAiProvidersConfig.mockClear();
  mockGlobalConfigDependencies(enableBusinessFeatures, options);

  const { getServerGlobalConfig } = await import('./index');
  return getServerGlobalConfig();
};

describe('getServerGlobalConfig', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('should only enable LobeHub by default in business feature mode', async () => {
    const providerConfig = await loadCapturedProviderConfig(true);

    expect(providerConfig[ModelProvider.LobeHub].enabled).toBe(true);
    expect(providerConfig[ModelProvider.Ollama].fetchOnClient).toBe(true);

    for (const provider of Object.values(ModelProvider)) {
      if (provider === ModelProvider.LobeHub) continue;

      expect(providerConfig[provider].enabled).toBe(false);
    }
  });

  it('should keep upstream defaults outside business feature mode', async () => {
    const providerConfig = await loadCapturedProviderConfig(false);

    expect(providerConfig[ModelProvider.LobeHub]).toBeUndefined();
    expect(providerConfig[ModelProvider.OpenAI]).toBeUndefined();
    expect(providerConfig[ModelProvider.DeepSeek]).toEqual({
      enabledKey: 'ENABLED_DEEPSEEK',
    });
  });

  it('should enable gateway mode for business builds', async () => {
    await expect(loadServerConfig(true)).resolves.toMatchObject({
      enableGatewayMode: true,
    });
  });

  it('should enable gateway mode for self-hosted builds only when explicitly enabled with a gateway url', async () => {
    await expect(
      loadServerConfig(false, {
        agentGatewayUrl: 'https://gateway.test.com',
        enableAgentGateway: true,
      }),
    ).resolves.toMatchObject({
      agentGatewayUrl: 'https://gateway.test.com',
      enableGatewayMode: true,
    });

    await expect(
      loadServerConfig(false, {
        agentGatewayUrl: 'https://gateway.test.com',
        enableAgentGateway: false,
      }),
    ).resolves.toMatchObject({
      agentGatewayUrl: 'https://gateway.test.com',
      enableGatewayMode: false,
    });

    await expect(loadServerConfig(false, { enableAgentGateway: true })).resolves.toMatchObject({
      enableGatewayMode: false,
    });
  });

  it('should tell clients which page collaboration flag is on', async () => {
    const gateway = { agentGatewayUrl: 'https://gateway.test.com' };

    await expect(
      loadServerConfig(true, { ...gateway, enableWorkspacePageCollab: true }),
    ).resolves.toMatchObject({ enablePageCollab: false, enableWorkspacePageCollab: true });
    await expect(
      loadServerConfig(true, { ...gateway, enablePageCollab: true }),
    ).resolves.toMatchObject({ enablePageCollab: true, enableWorkspacePageCollab: false });
  });

  it('should declare gateway protocol 2 only where the v2 socket exists', async () => {
    // The business gateway serves `/v2/ws`; `lobehub/lobehub-gateway`, which is
    // what a self-hosted deployment runs, serves only `/ws`.
    await expect(loadServerConfig(true)).resolves.toMatchObject({ agentGatewayProtocol: 2 });
    await expect(
      loadServerConfig(false, {
        agentGatewayUrl: 'https://gateway.test.com',
        enableAgentGateway: true,
      }),
    ).resolves.toMatchObject({ agentGatewayProtocol: 1 });
  });

  it('should let AGENT_GATEWAY_PROTOCOL correct either guess', async () => {
    await expect(
      loadServerConfig(false, {
        agentGatewayProtocol: 2,
        agentGatewayUrl: 'https://gateway.test.com',
        enableAgentGateway: true,
      }),
    ).resolves.toMatchObject({ agentGatewayProtocol: 2 });

    // An on-prem business deployment sitting in front of a v1 gateway.
    await expect(loadServerConfig(true, { agentGatewayProtocol: 1 })).resolves.toMatchObject({
      agentGatewayProtocol: 1,
    });
  });

  // The client-driven chat path builds tool names in the browser, so `0`
  // (tool-name compression off) only takes effect if the server ships the value
  // with the global config.
  it('should expose TOOL_NAME_MAX_LENGTH to the client, including 0', async () => {
    await expect(loadServerConfig(false, { toolNameMaxLengthEnv: '0' })).resolves.toMatchObject({
      toolNameMaxLength: 0,
    });

    await expect(loadServerConfig(false, { toolNameMaxLengthEnv: '30' })).resolves.toMatchObject({
      toolNameMaxLength: 30,
    });

    await expect(loadServerConfig(false)).resolves.toMatchObject({
      toolNameMaxLength: undefined,
    });
  });

  // The value shipped to the client must be parsed exactly like the resolver
  // parses `process.env` on the server — same env value, same tool names on both
  // sides — and a typo must never take the whole global config down.
  it('should parse TOOL_NAME_MAX_LENGTH like the resolver, falling back instead of throwing', async () => {
    const cases: [string, number | undefined][] = [
      ['64', 64],
      ['1e2', 1], // parseInt semantics, not Number()
      ['2048', 2048], // no upper bound
      [' ', undefined], // not `0`
      ['-5', undefined],
      ['abc', undefined],
      ['', undefined],
    ];

    for (const [raw, expected] of cases) {
      await expect(loadServerConfig(false, { toolNameMaxLengthEnv: raw })).resolves.toMatchObject({
        toolNameMaxLength: expected,
      });
    }
  });

  it('should expose DEVICE_GATEWAY_PUBLIC_URL without a device gateway service token', async () => {
    vi.stubEnv('DEVICE_GATEWAY_PUBLIC_URL', 'https://device-gateway.example.com');
    vi.stubEnv('DEVICE_GATEWAY_SERVICE_TOKEN', undefined);
    vi.stubEnv('DEVICE_GATEWAY_URL', undefined);

    await expect(loadServerConfig(false)).resolves.toHaveProperty(
      'deviceGatewayUrl',
      'https://device-gateway.example.com',
    );
  });

  it('advertises the Go gateway only when the deployment has no other device gateway', async () => {
    for (const [key, value] of Object.entries({
      APP_URL: 'http://localhost:3010',
      DEVICE_GATEWAY_PUBLIC_URL: 'https://public-gateway.example.com',
      DEVICE_GATEWAY_URL: 'https://internal-gateway.example.com',
      INTERNAL_RPC_PORT: '3313',
      INTERNAL_RPC_TOKENS: `agent-runtime=${'h'.repeat(32)}`,
      JWKS_KEY: 'configured',
      AGENT_RUNTIME_DEPLOYMENT_ID: 'local',
      AGENT_RUNTIME_DEVICE_GATEWAY_URL: 'https://go.example.com',
      AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32),
      AGENT_RUNTIME_GATEWAY_URL: 'http://localhost:8001',
      AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
      AGENT_RUNTIME_WORKER_URL: 'http://localhost:8002',
    }))
      vi.stubEnv(key, value);
    const both = await loadServerConfig(false);
    expect(both.deviceGatewayUrl).toBe('https://public-gateway.example.com');
    expect(both).not.toHaveProperty('deviceGatewayEngine');

    vi.stubEnv('DEVICE_GATEWAY_URL', undefined);
    await expect(loadServerConfig(false)).resolves.toMatchObject({
      deviceGatewayEngine: 'go-v1',
      deviceGatewayUrl: 'https://go.example.com',
    });
  });

  it('should expose the OIDC issuer derived from APP_URL, as the provider does', async () => {
    await expect(
      loadServerConfig(false, { appUrl: 'https://chat.example.com/' }),
    ).resolves.toHaveProperty('oidcIssuer', 'https://chat.example.com/oidc');
  });

  it('names the domain of the OIDC service only while this server uses the service', async () => {
    const OIDC_PUBLIC_URL = 'https://id.example.com';
    await expect(
      loadServerConfig(false, {
        authEnv: { OIDC_PUBLIC_URL, OIDC_SERVICE_URL: 'http://oidc.internal:3311' },
      }),
    ).resolves.toHaveProperty('oidcPublicUrl', OIDC_PUBLIC_URL);
    await expect(
      loadServerConfig(false, { authEnv: { OIDC_PUBLIC_URL } }),
    ).resolves.not.toHaveProperty('oidcPublicUrl');
  });

  it('offers the API service in Go only where there is one', async () => {
    await expect(loadServerConfig(false)).resolves.toHaveProperty('enableGoApi', false);
    vi.stubEnv('GO_API_URL', 'http://api:3314');
    await expect(loadServerConfig(false)).resolves.toHaveProperty('enableGoApi', true);
  });

  it('names the domain of its passkeys, for the apps', async () => {
    await expect(
      loadServerConfig(false, { appUrl: 'https://chat.example.com' }),
    ).resolves.toHaveProperty('passkeyDomain', 'chat.example.com');
  });

  it('reports internal device gateway configuration independently of its public URL', async () => {
    vi.stubEnv('DEVICE_GATEWAY_URL', undefined);
    vi.stubEnv('DEVICE_GATEWAY_PUBLIC_URL', 'https://public-gateway.example.com');
    await expect(loadServerConfig(false)).resolves.toHaveProperty('deviceGatewayConfigured', false);

    vi.stubEnv('DEVICE_GATEWAY_URL', 'https://internal-gateway.example.com');
    vi.stubEnv('DEVICE_GATEWAY_PUBLIC_URL', undefined);
    const config = await loadServerConfig(false);
    expect(config.deviceGatewayConfigured).toBe(true);
    expect(config.deviceGatewayUrl).toBeUndefined();
  });

  it('should show the DEFAULT_FILES_CONFIG embedding model as the file embedding default', async () => {
    const config = await loadServerConfig(false, { filesConfigEnv: 'bge-m3' });

    expect(config.systemAgent?.fileEmbedding).toEqual({ model: 'bge-m3', provider: 'ollama' });
  });

  it('should not fail the client config on an invalid DEFAULT_FILES_CONFIG', async () => {
    const config = await loadServerConfig(false, { filesConfigEnv: 'invalid' });

    expect(config.systemAgent?.fileEmbedding).toBeUndefined();
  });

  it('should expose the LOBEHUB_URL origin that file links are built on', async () => {
    await expect(
      loadServerConfig(false, { lobehubUrl: 'https://files.example.com/' }),
    ).resolves.toHaveProperty('fileLinkOrigin', 'https://files.example.com');
    await expect(loadServerConfig(false)).resolves.not.toHaveProperty('fileLinkOrigin');
  });

  it('should expose the EDGE_URL origin ahead of LOBEHUB_URL', async () => {
    await expect(
      loadServerConfig(false, {
        edgeUrl: 'https://edge.example.com',
        lobehubUrl: 'https://files.example.com',
      }),
    ).resolves.toHaveProperty('fileLinkOrigin', 'https://edge.example.com');
  });

  it('should not expose an origin when LOBEHUB_URL carries a path, which an origin cannot express', async () => {
    await expect(
      loadServerConfig(false, { lobehubUrl: 'https://cdn.example.com/lobehub' }),
    ).resolves.not.toHaveProperty('fileLinkOrigin');
  });

  it('should omit the OIDC issuer when APP_URL is not configured', async () => {
    await expect(loadServerConfig(false)).resolves.not.toHaveProperty('oidcIssuer');
  });

  it('should only advertise Agent Mail when it has a receive path', async () => {
    vi.stubEnv('LINQ_API_KEY', undefined);
    vi.stubEnv('AGENT_MAIL_API_KEY', 'am_test');
    vi.stubEnv('AGENT_MAIL_WEBHOOK_URL', undefined);
    vi.stubEnv('AGENT_MAIL_WEBHOOK_SECRET', undefined);

    // A mailbox that can be opened but never receives is not an offer.
    await expect(loadServerConfig(false)).resolves.toHaveProperty('agentIdentityProviders', []);

    // The shared signing secret is enough: deliveries are verified against it
    // when the account carries no webhook of its own.
    vi.stubEnv('AGENT_MAIL_WEBHOOK_SECRET', 'whsec_mail');
    await expect(loadServerConfig(false)).resolves.toHaveProperty('agentIdentityProviders', [
      'agent-mail',
    ]);
  });

  it('should advertise Agent Mail when provisioning registers its own webhook', async () => {
    vi.stubEnv('LINQ_API_KEY', undefined);
    vi.stubEnv('AGENT_MAIL_API_KEY', 'am_test');
    vi.stubEnv('AGENT_MAIL_WEBHOOK_SECRET', undefined);
    vi.stubEnv('AGENT_MAIL_WEBHOOK_URL', 'https://chat.example.com/accounts/webhooks/agent-mail');

    await expect(loadServerConfig(false)).resolves.toHaveProperty('agentIdentityProviders', [
      'agent-mail',
    ]);
  });
});
