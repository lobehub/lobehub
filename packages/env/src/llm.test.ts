// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getLLMConfig } from './llm';

afterEach(() => vi.unstubAllEnvs());

describe('TypeSafe deployment credentials', () => {
  it('exposes the configured key to model runtime and enables the provider', () => {
    vi.stubEnv('TYPESAFE_API_KEY', 'test-typesafe-key');
    const config = getLLMConfig();
    expect(config.ENABLED_TYPESAFE).toBe(true);
    expect(config.TYPESAFE_API_KEY).toBe('test-typesafe-key');
  });

  it.each([undefined, ''])('keeps TypeSafe disabled without a key (%s)', (key) => {
    vi.stubEnv('TYPESAFE_API_KEY', key);
    expect(getLLMConfig().ENABLED_TYPESAFE).toBe(false);
  });
});

describe('fal credentials', () => {
  it('reads FAL_API_KEY', () => {
    vi.stubEnv('FAL_API_KEY', 'fal-api-key');
    vi.stubEnv('FAL_KEY', 'fal-sdk-key');
    expect(getLLMConfig().FAL_API_KEY).toBe('fal-api-key');
  });

  it('falls back to FAL_KEY, the name fal SDKs use', () => {
    vi.stubEnv('FAL_API_KEY', '');
    vi.stubEnv('FAL_KEY', 'fal-sdk-key');
    expect(getLLMConfig().FAL_API_KEY).toBe('fal-sdk-key');
  });
});

describe('LobeBase enablement', () => {
  it.each([undefined, '', '1'])('is on by default (ENABLED_LOBEBASE=%s)', (value) => {
    vi.stubEnv('ENABLED_LOBEBASE', value);
    expect(getLLMConfig().ENABLED_LOBEBASE).toBe(true);
  });

  it('is off when ENABLED_LOBEBASE=0', () => {
    vi.stubEnv('ENABLED_LOBEBASE', '0');
    expect(getLLMConfig().ENABLED_LOBEBASE).toBe(false);
  });
});

describe('API429 deployment credentials', () => {
  it('exposes the configured key and proxy URL to model runtime and enables the provider', () => {
    vi.stubEnv('API429_API_KEY', 'sk-test-api429');
    vi.stubEnv('API429_PROXY_URL', 'https://gateway.api429.com/v1');
    const config = getLLMConfig();
    expect(config.ENABLED_API429).toBe(true);
    expect(config.API429_API_KEY).toBe('sk-test-api429');
    expect(config.API429_PROXY_URL).toBe('https://gateway.api429.com/v1');
  });

  it.each([undefined, ''])('keeps API429 disabled without a key (%s)', (key) => {
    vi.stubEnv('API429_API_KEY', key);
    expect(getLLMConfig().ENABLED_API429).toBe(false);
  });
});
