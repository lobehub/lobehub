import { describe, expect, it } from 'vitest';

import { DroidRuntime } from './runtime';
import { buildDroidAcpArgs } from './session';

const runtime = new DroidRuntime();

describe('DroidRuntime', () => {
  it('prepares a runtime-only Anthropic model with an environment credential reference', async () => {
    const plan = await runtime.prepareServerDefaultBinding({
      args: [
        '--settings',
        '/other/settings.json',
        '--settings=/another/settings.json',
        '--tag',
        'keep',
      ],
      endpoint: 'https://example.test',
      env: { FACTORY_API_KEY: 'native-identity', LOBEHUB_DROID_API_KEY: 'stale-token' },
      model: 'vendor/model',
      modelDescriptor: {
        abilities: { reasoning: true, vision: true },
        maxOutput: 8192,
        model: 'vendor/model',
        nativeResponses: false,
      },
      profileDir: '/managed/droid',
    });
    expect(plan.args).toEqual(['--settings', '/managed/droid/settings.json', '--tag', 'keep']);
    expect(plan.model).toBe('custom:LobeHub-Server-Default-0');
    expect(plan.operationTokenEnvKey).toBe('LOBEHUB_DROID_API_KEY');
    expect(plan.env).toEqual({ FACTORY_API_KEY: 'native-identity' });
    expect(JSON.parse(plan.profileFiles![0].content)).toEqual({
      customModels: [
        {
          apiKey: '${LOBEHUB_DROID_API_KEY}',
          baseUrl: 'https://example.test/api/v1/anthropic',
          displayName: 'LobeHub Server Default',
          maxOutputTokens: 8192,
          model: 'lobehub/vendor/model',
          noImageSupport: false,
          provider: 'anthropic',
        },
      ],
    });
    expect(JSON.stringify(plan.profileFiles)).not.toContain('stale-token');
    // The binding args are what the ACP session launches Droid with.
    expect(buildDroidAcpArgs(plan.args)).toEqual(['exec', '--output-format', 'acp', ...plan.args]);
  });
});
