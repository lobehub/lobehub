import { describe, expect, it } from 'vitest';

import { applyMemberModelOverrideToHeterogeneousProvider } from './agencyConfig';

describe('applyMemberModelOverrideToHeterogeneousProvider', () => {
  it('replaces the CLI model and clears a contradicting model flag', () => {
    expect(
      applyMemberModelOverrideToHeterogeneousProvider(
        { args: ['--model', 'opus'], effort: 'high', type: 'claude-code' },
        { model: 'sonnet', provider: 'claude-code' },
      ),
    ).toMatchObject({ args: [], effort: 'high', model: 'sonnet', type: 'claude-code' });
  });

  it('ignores a model picked for another runtime', () => {
    const config = { model: 'opus', type: 'claude-code' as const };

    expect(
      applyMemberModelOverrideToHeterogeneousProvider(config, {
        model: 'gpt-5',
        provider: 'openai',
      }),
    ).toBe(config);
  });

  it('keeps the API binding under API auth', () => {
    const config = {
      apiConfig: { model: 'claude-opus', providerId: 'anthropic' },
      authMode: 'api' as const,
      type: 'claude-code' as const,
    };

    expect(
      applyMemberModelOverrideToHeterogeneousProvider(config, {
        model: 'sonnet',
        provider: 'claude-code',
      }),
    ).toBe(config);
  });

  it('returns the config unchanged without an override', () => {
    const config = { model: 'opus', type: 'claude-code' as const };

    expect(applyMemberModelOverrideToHeterogeneousProvider(config, undefined)).toBe(config);
  });
});
