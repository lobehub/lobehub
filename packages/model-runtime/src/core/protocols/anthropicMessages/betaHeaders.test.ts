import { afterEach, describe, expect, it, vi } from 'vitest';

import { withAnthropicBeta } from './betaHeaders';

afterEach(() => vi.unstubAllEnvs());

describe('withAnthropicBeta', () => {
  it('keeps the betas configured on the client, in the environment and on the request', () => {
    vi.stubEnv('ANTHROPIC_BETA_HEADERS', 'from-env, shared');

    expect(
      withAnthropicBeta(
        'added',
        { 'Anthropic-Beta': 'from-request', 'x-trace': '1' },
        { 'anthropic-beta': 'from-client,shared' },
      ),
    ).toEqual({
      'anthropic-beta': 'from-client,shared,from-env,from-request,added',
      'x-trace': '1',
    });
  });

  it('names a beta once', () => {
    expect(withAnthropicBeta('added', { 'anthropic-beta': 'added' })).toEqual({
      'anthropic-beta': 'added',
    });
  });
});
