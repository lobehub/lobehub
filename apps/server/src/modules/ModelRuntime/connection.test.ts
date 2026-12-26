import { afterEach, describe, expect, it, vi } from 'vitest';

const getLLMConfig = vi.hoisted(() => vi.fn((): Record<string, string> => ({})));
vi.mock('@/envs/llm', () => ({ getLLMConfig }));

const { describeProviderConnection } = await import('./index');

afterEach(() => {
  vi.unstubAllEnvs();
  getLLMConfig.mockReturnValue({});
});

describe('describeProviderConnection', () => {
  it('keeps the address a user typed together with the account', () => {
    expect(
      describeProviderConnection('openai', { apiKey: 'a,b', baseURL: 'https://user.test/v1' }),
    ).toEqual({ account: { apiKey: 'a,b', baseURL: 'https://user.test/v1' }, options: {} });
  });

  it('names an address of the deployment as an option', () => {
    vi.stubEnv('OPENAI_PROXY_URL', 'https://proxy.test/v1');
    getLLMConfig.mockReturnValue({ OPENAI_API_KEY: 'deployment' });

    expect(describeProviderConnection('openai', {})).toEqual({
      account: { apiKey: 'deployment' },
      options: { baseURL: 'https://proxy.test/v1' },
    });
  });

  it('never hands the key of the deployment to an address of a user or a custom provider', () => {
    vi.stubEnv('OPENAI_PROXY_URL', 'https://proxy.test/v1');
    getLLMConfig.mockReturnValue({ OPENAI_API_KEY: 'deployment' });

    expect(describeProviderConnection('openai', { baseURL: 'https://user.test/v1' })).toEqual({
      account: { baseURL: 'https://user.test/v1' },
      options: {},
    });
    expect(describeProviderConnection('mine', { runtimeProvider: 'openai' })).toEqual({
      account: {},
      options: {},
    });
  });

  it('does not mix the account of a user with the one of the deployment', () => {
    getLLMConfig.mockReturnValue({
      AWS_ACCESS_KEY_ID: 'deployment-id',
      AWS_REGION: 'us-east-1',
      AWS_SECRET_ACCESS_KEY: 'deployment-secret',
      AWS_SESSION_TOKEN: 'deployment-session',
    });

    expect(
      describeProviderConnection('bedrock', {
        awsAccessKeyId: 'id',
        awsRegion: 'eu-west-1',
        awsSecretAccessKey: 'secret',
      }),
    ).toEqual({
      account: { awsAccessKeyId: 'id', awsSecretAccessKey: 'secret' },
      options: { region: 'eu-west-1' },
    });
    expect(describeProviderConnection('bedrock', {})).toEqual({
      account: {
        awsAccessKeyId: 'deployment-id',
        awsSecretAccessKey: 'deployment-secret',
        awsSessionToken: 'deployment-session',
      },
      options: { region: 'us-east-1' },
    });
  });

  it('separates the tokens of an account that signed in', () => {
    expect(
      describeProviderConnection('githubcopilot', {
        bearerToken: 'short',
        bearerTokenExpiresAt: 17,
        oauthAccessToken: 'long',
      }),
    ).toEqual({
      account: { copilotToken: 'short', copilotTokenExpiresAt: '17', githubToken: 'long' },
      options: {},
    });
    expect(describeProviderConnection('githubcopilot', { apiKey: 'pat' }).account).toEqual({
      githubToken: 'pat',
    });
  });

  it('knows an account ID from an address by who set it', () => {
    getLLMConfig.mockReturnValue({
      CLOUDFLARE_API_KEY: 'deployment',
      CLOUDFLARE_BASE_URL_OR_ACCOUNT_ID: 'deployment-account',
    });

    expect(
      describeProviderConnection('cloudflare', {
        apiKey: 'own',
        cloudflareBaseURLOrAccountID: 'own-account',
      }),
    ).toEqual({ account: { apiKey: 'own', baseURLOrAccountID: 'own-account' }, options: {} });
    expect(describeProviderConnection('cloudflare', {})).toEqual({
      account: { apiKey: 'deployment' },
      options: { baseURLOrAccountID: 'deployment-account' },
    });
  });

  it('takes the project of a service account from the account', () => {
    vi.stubEnv('VERTEXAI_PROJECT', 'deployment-project');
    vi.stubEnv('VERTEXAI_LOCATION', 'global');
    vi.stubEnv('VERTEXAI_CREDENTIALS', '');
    const account = JSON.stringify({ project_id: 'own-project', type: 'service_account' });

    expect(
      describeProviderConnection('vertexai', { apiKey: account, vertexAIRegion: 'us-central1' }),
    ).toEqual({ account: { apiKey: account }, options: { location: 'us-central1' } });
    expect(describeProviderConnection('vertexai', {})).toEqual({
      account: {},
      options: { deploymentCredential: true, location: 'global', project: 'deployment-project' },
    });
  });

  it('marks a Google account of the deployment, and only that', () => {
    const account = JSON.stringify({ type: 'authorized_user' });
    vi.stubEnv('VERTEXAI_CREDENTIALS', account);
    vi.stubEnv('VERTEXAI_LOCATION', '');
    vi.stubEnv('VERTEXAI_PROJECT', '');

    expect(describeProviderConnection('vertexai', {})).toEqual({
      account: { apiKey: account },
      options: { deploymentCredential: true },
    });
    for (const [provider, payload] of [
      ['vertexai', { apiKey: account }],
      ['vertexai', { baseURL: 'https://user.test' }],
      ['mine', { runtimeProvider: 'vertexai' }],
      ['openai', {}],
    ] as const)
      expect(describeProviderConnection(provider, payload).options).not.toHaveProperty(
        'deploymentCredential',
      );
  });
});
