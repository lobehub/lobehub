// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { describeProviderConnection } from '@/server/modules/ModelRuntime';

import { getServerAiProviderConfig } from '..';

describe('self-hosted magpie', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('uses the deployment key on the server and keeps it out of the client config', async () => {
    vi.stubEnv('ENABLED_MAGPIE', '');
    vi.stubEnv('MAGPIE_API_KEY', 'deployment-key');
    vi.stubEnv('MAGPIE_PROXY_URL', 'https://gateway.example.com/v1');
    vi.stubEnv('MAGPIE_MODEL_LIST', '+my-model=My Model');

    const config = await getServerAiProviderConfig(ModelProvider.Magpie);

    expect(config).toMatchObject({
      enabled: true,
      enabledModels: ['my-model'],
      fetchOnClient: false,
    });
    expect(JSON.stringify(config)).not.toContain('deployment-key');
    expect(describeProviderConnection('magpie', {})).toEqual({
      account: { apiKey: 'deployment-key' },
      options: { baseURL: 'https://gateway.example.com/v1' },
    });
  });

  it.each([
    [undefined, undefined, false],
    ['', '', false],
    ['1', undefined, true],
    ['0', 'deployment-key', false],
  ] as const)('resolves ENABLED_MAGPIE=%s with key %s', async (enabled, key, expected) => {
    vi.stubEnv('ENABLED_MAGPIE', enabled);
    vi.stubEnv('MAGPIE_API_KEY', key);
    vi.stubEnv('MAGPIE_PROXY_URL', undefined);

    const config = await getServerAiProviderConfig(ModelProvider.Magpie);
    expect(config).toMatchObject({ enabled: expected, fetchOnClient: true });
  });
});
