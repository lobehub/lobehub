import { afterEach, describe, expect, it, vi } from 'vitest';

import { getFileConfig } from '../file';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getFileConfig', () => {
  it('treats the empty S3 endpoints a container image declares as unset', () => {
    vi.stubEnv('S3_ENDPOINT', '');
    vi.stubEnv('S3_INTERNAL_ENDPOINT', '');

    const env = getFileConfig();

    expect(env.S3_ENDPOINT).toBeUndefined();
    expect(env.S3_INTERNAL_ENDPOINT).toBeUndefined();
  });

  it('still rejects an endpoint that is not a URL', () => {
    vi.stubEnv('S3_ENDPOINT', 'not a url');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => getFileConfig()).toThrow('Invalid environment variables');
  });
});
