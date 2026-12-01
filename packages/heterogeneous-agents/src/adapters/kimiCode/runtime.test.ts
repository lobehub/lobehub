import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PrepareProviderBindingContext, StartProviderBindingProxy } from '../runtimeTypes';
import { KimiCodeRuntime } from './runtime';

const runtime = new KimiCodeRuntime();

const closeMock = vi.fn();
const closeSyncMock = vi.fn();
/** Stands in for the host-owned proxy Desktop passes as `startProxy`. */
const startProviderBindingProxyMock = vi.fn<StartProviderBindingProxy>();

const bindingContext = (
  protocol: PrepareProviderBindingContext['resolution']['protocol'],
  endpoint: string | undefined = 'https://gateway.example.com/v1',
): PrepareProviderBindingContext => ({
  args: [
    '--model',
    'stale-model',
    '-mshort-stale-model',
    '-S',
    'short-stale-session',
    '--resume=other-stale-session',
    '--session=stale-session',
    '--session',
    '--verbose',
    '--model=other-stale-model',
    '--continue',
    '-c',
    '-C',
  ],
  env: {
    KEEP_ME: 'yes',
    KIMI_CODE_HOME: '/user/kimi',
    KIMI_MODEL_API_KEY: 'stale-key',
    KIMI_MODEL_BASE_URL: 'https://stale.example.com',
    KIMI_MODEL_NAME: 'stale-model',
    KIMI_MODEL_PROVIDER_TYPE: 'kimi',
  },
  profileDir: '/managed/kimi',
  reference: {
    apiConfig: { model: 'bound-model', providerId: 'provider-test' },
    kind: 'provider',
  },
  resolution: {
    agentType: 'kimi-code',
    apiConfig: { model: 'bound-model', providerId: 'provider-test' },
    endpoint,
    protocol,
    providerId: 'provider-test',
    runtimeConfig: {
      config: {},
      keyVaults: {
        apiKey: ' bound-key ',
        ...(endpoint ? { baseURL: endpoint } : {}),
      },
      settings: { sdkType: protocol === 'anthropic-messages' ? 'anthropic' : 'openai' },
    },
  },
  runDir: '/managed/run',
  startProxy: startProviderBindingProxyMock,
});

describe('KimiCodeRuntime', () => {
  beforeEach(() => {
    closeMock.mockReset();
    closeSyncMock.mockReset();
    startProviderBindingProxyMock.mockReset();
    startProviderBindingProxyMock.mockImplementation(async ({ protocol }) => ({
      clientApiKey: 'proxy-client-key',
      close: closeMock,
      closeSync: closeSyncMock,
      endpoint:
        protocol === 'anthropic-messages' ? 'http://127.0.0.1:4321' : 'http://127.0.0.1:4321/v1',
    }));
  });

  it('prepares the server-default Anthropic binding without persisting its operation token', async () => {
    const plan = await runtime.prepareServerDefaultBinding({
      args: ['--model', 'stale-model', '--verbose'],
      endpoint: 'https://app.example.com',
      env: { KEEP_ME: 'yes', KIMI_MODEL_API_KEY: 'stale-token' },
      model: 'kimi-k2.6',
      profileDir: '/managed/kimi',
    });

    expect(plan).toMatchObject({
      args: ['--verbose'],
      env: {
        KEEP_ME: 'yes',
        KIMI_CODE_HOME: '/managed/kimi',
        KIMI_MODEL_BASE_URL: 'https://app.example.com/api/v1/anthropic',
        KIMI_MODEL_NAME: 'lobehub/kimi-k2.6',
        KIMI_MODEL_PROVIDER_TYPE: 'anthropic',
      },
      operationTokenEnvKey: 'KIMI_MODEL_API_KEY',
    });
    expect(plan.env.KIMI_MODEL_API_KEY).toBeUndefined();
  });

  it.each([
    ['openai-chat-completions', 'openai', 'http://127.0.0.1:4321/v1'],
    ['anthropic-messages', 'anthropic', 'http://127.0.0.1:4321'],
  ] as const)(
    'injects a secret-free proxy binding for %s',
    async (protocol, providerType, proxyEndpoint) => {
      const plan = await runtime.prepareProviderBinding(bindingContext(protocol));
      const { env, ...nonEnvironmentPlan } = plan;

      expect(plan.args).toEqual(['--verbose']);
      expect(env).toEqual({
        KEEP_ME: 'yes',
        KIMI_CODE_HOME: '/managed/kimi',
        KIMI_MODEL_API_KEY: 'proxy-client-key',
        KIMI_MODEL_BASE_URL: proxyEndpoint,
        KIMI_MODEL_NAME: 'bound-model',
        KIMI_MODEL_PROVIDER_TYPE: providerType,
      });
      expect(startProviderBindingProxyMock).toHaveBeenCalledWith({
        apiKey: 'bound-key',
        endpoint: 'https://gateway.example.com/v1',
        protocol,
      });
      expect(plan.cleanup).toBe(closeMock);
      expect(plan.cleanupSync).toBe(closeSyncMock);
      expect(plan.profileFiles).toBeUndefined();
      expect(plan.runFiles).toBeUndefined();
      expect(JSON.stringify(nonEnvironmentPlan)).not.toContain('bound-key');
      expect(JSON.stringify(env)).not.toContain('bound-key');
    },
  );

  it('overrides inherited base URLs with the local proxy for official providers', async () => {
    const context = bindingContext('openai-chat-completions');
    context.reference.apiConfig.providerId = 'openai';
    context.resolution.apiConfig.providerId = 'openai';
    context.resolution.endpoint = undefined;
    context.resolution.providerId = 'openai';
    delete context.resolution.runtimeConfig.keyVaults.baseURL;
    const plan = await runtime.prepareProviderBinding(context);

    expect(startProviderBindingProxyMock).toHaveBeenCalledWith({
      apiKey: 'bound-key',
      endpoint: undefined,
      protocol: 'openai-chat-completions',
    });
    expect(plan.env.KIMI_MODEL_BASE_URL).toBe('http://127.0.0.1:4321/v1');
    expect(plan.env.KIMI_MODEL_PROVIDER_TYPE).toBe('openai');
  });

  it.each(['openai-responses', 'google-generative-ai'] as const)(
    'rejects unsupported %s bindings instead of writing provider config',
    async (protocol) => {
      await expect(runtime.prepareProviderBinding(bindingContext(protocol))).rejects.toThrow(
        `Kimi Code cannot use ${protocol}.`,
      );
      expect(startProviderBindingProxyMock).not.toHaveBeenCalled();
    },
  );

  it('rejects an empty provider API key', async () => {
    const context = bindingContext('anthropic-messages');
    context.resolution.runtimeConfig.keyVaults.apiKey = '  ';

    await expect(runtime.prepareProviderBinding(context)).rejects.toThrow(
      'Kimi Code provider binding requires an API key.',
    );
    expect(startProviderBindingProxyMock).not.toHaveBeenCalled();
  });
});
