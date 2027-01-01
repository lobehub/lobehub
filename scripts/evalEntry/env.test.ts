// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { SANDBOX_PORT, STORAGE_URL, withEvalDefaults } from './env';

describe('withEvalDefaults', () => {
  it('fills what the image declares as empty strings', () => {
    const env = withEvalDefaults({ APP_URL: '', KEY_VAULTS_SECRET: '', S3_ENDPOINT: '' });

    expect(env.APP_URL).toBe('http://localhost:3210');
    expect(Buffer.from(env.KEY_VAULTS_SECRET!, 'base64')).toHaveLength(32);
    expect(JSON.parse(env.JWKS_KEY!).keys[0]).toMatchObject({ alg: 'RS256', kty: 'RSA' });
    expect(env.S3_ENDPOINT).toBe(STORAGE_URL);
    expect(env.SANDBOX_PROVIDER).toBe('onlyboxes');
    expect(env.ONLYBOXES_BASE_URL).toBe(`http://127.0.0.1:${SANDBOX_PORT}`);
  });

  it('makes other secrets every time', () => {
    expect(withEvalDefaults({}).AUTH_SECRET).not.toBe(withEvalDefaults({}).AUTH_SECRET);
  });

  it('keeps what the caller set, and never mixes it with half of the defaults', () => {
    const env = withEvalDefaults({
      APP_URL: 'http://lobehub:3210',
      S3_ENDPOINT: 'http://storage:9000',
      SANDBOX_PROVIDER: 'market',
    });

    expect(env.APP_URL).toBe('http://lobehub:3210');
    expect(env.S3_BUCKET).toBeUndefined();
    expect(env.SANDBOX_PROVIDER).toBe('market');
    expect(env.ONLYBOXES_BASE_URL).toBeUndefined();
  });

  it('has no sandbox to fall back to when local-system is used', () => {
    const env = withEvalDefaults({ EVAL_LOCAL_SYSTEM: '1' });

    expect(env.EVAL_LOCAL_SYSTEM_URL).toBe('http://127.0.0.1:9603');
    expect(env.SANDBOX_PROVIDER).toBeUndefined();
  });
});
