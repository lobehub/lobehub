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

describe('Teapot Router deployment credentials', () => {
  it('exposes the configured key to model runtime and enables the provider', () => {
    vi.stubEnv('TEAPOTROUTER_API_KEY', 'test-teapotrouter-key');
    const config = getLLMConfig();
    expect(config.ENABLED_TEAPOTROUTER).toBe(true);
    expect(config.TEAPOTROUTER_API_KEY).toBe('test-teapotrouter-key');
  });

  it.each([undefined, ''])('keeps Teapot Router disabled without a key (%s)', (key) => {
    vi.stubEnv('TEAPOTROUTER_API_KEY', key);
    expect(getLLMConfig().ENABLED_TEAPOTROUTER).toBe(false);
  });
});
