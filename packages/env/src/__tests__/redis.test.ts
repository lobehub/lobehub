import { afterEach, describe, expect, it, vi } from 'vitest';

import { getRedisEnv } from '../redis';

describe('CONFIG_REDIS_URL', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    { expected: 'redis://new', name: 'reads the new name', next: 'redis://new', old: undefined },
    {
      expected: 'redis://new',
      name: 'prefers the new name',
      next: 'redis://new',
      old: 'redis://old',
    },
    {
      expected: 'redis://old',
      name: 'falls back to INTERNAL_REDIS_URL',
      next: ' ',
      old: 'redis://old',
    },
    { expected: undefined, name: 'is unset when both are blank', next: '', old: ' ' },
  ])('$name', ({ expected, next, old }) => {
    vi.stubEnv('CONFIG_REDIS_URL', next);
    vi.stubEnv('INTERNAL_REDIS_URL', old);

    expect(getRedisEnv().CONFIG_REDIS_URL).toBe(expected);
  });
});

describe('AGENT_RUNTIME_REDIS_URL', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    {
      expected: 'redis://engine',
      name: 'is read without the space around it',
      value: ' redis://engine\n',
    },
    { expected: undefined, name: 'is unset when it is blank', value: ' ' },
    { expected: undefined, name: 'does not fall back to REDIS_URL', value: undefined },
  ])('$name', ({ expected, value }) => {
    vi.stubEnv('REDIS_URL', 'redis://main');
    vi.stubEnv('AGENT_RUNTIME_REDIS_URL', value);

    expect(getRedisEnv().AGENT_RUNTIME_REDIS_URL).toBe(expected);
  });
});
