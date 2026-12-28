import { describe, expect, it } from 'vitest';

import {
  CODEX_HOSTED_LOGIN_ENV,
  serializeCodexHostedLogin,
  takeCodexHostedLogin,
} from './hostedLogin';

const envWith = (value: string) =>
  ({ [CODEX_HOSTED_LOGIN_ENV]: value }) as unknown as NodeJS.ProcessEnv;

describe('takeCodexHostedLogin', () => {
  it('reads the login once and takes it out of the env', () => {
    const login = { accessToken: 'token', chatgptAccountId: 'acc', chatgptPlanType: 'pro' };
    const env = envWith(serializeCodexHostedLogin(login));
    expect(takeCodexHostedLogin(env)).toEqual(login);
    expect(env).not.toHaveProperty(CODEX_HOSTED_LOGIN_ENV);
    expect(takeCodexHostedLogin(env)).toBeUndefined();
  });

  it.each(['not json secret-token', '{"accessToken":"secret-token"}'])(
    'refuses a malformed login without quoting it: %s',
    (value) => {
      const env = envWith(value);
      let error: unknown;
      try {
        takeCodexHostedLogin(env);
      } catch (caught) {
        error = caught;
      }
      expect(String(error)).toContain('malformed');
      expect(String(error)).not.toContain('secret-token');
      expect(env).not.toHaveProperty(CODEX_HOSTED_LOGIN_ENV);
    },
  );
});
