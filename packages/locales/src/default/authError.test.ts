import { describe, expect, it } from 'vitest';

import en from '../../../../locales/en-US/authError.json';
import zh from '../../../../locales/zh-CN/authError.json';
import authError from './authError';

describe('OAuth callback errors', () => {
  it.each([
    ['invalid_callback_request', 'response'],
    ['invalid_code', 'code'],
    ['issuer_mismatch', 'issuer'],
    ['no_code', 'authorization code'],
    ['oauth_provider_not_found', 'provider'],
    ['state_mismatch', 'session'],
    ['state_not_found', 'identifier'],
    ['unable_to_get_user_info', 'profile'],
    ['unable_to_link_account', 'link'],
  ])('explains %s in the default and maintained locales', (error, detail) => {
    const key = `codes.${error.toUpperCase()}` as keyof typeof authError;
    expect(authError[key]).toEqual(expect.stringContaining(detail));
    expect(en[key]).toBe(authError[key]);
    expect(zh[key]).toEqual(expect.stringMatching(/\p{Script=Han}/u));
    expect(zh[key]).not.toBe(zh['codes.UNKNOWN']);
  });

  it('covers unverified email and expired sessions when linking fails', () => {
    const key = 'codes.UNABLE_TO_LINK_ACCOUNT';
    expect(en[key]).toMatch(/email is verified.*sign in.*contact your administrator/);
    expect(zh[key]).toMatch(/验证邮箱.*重新登录.*联系管理员/);
  });
});
