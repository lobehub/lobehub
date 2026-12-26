import { describe, expect, it } from 'vitest';

import { locales } from '@/locales/resources';

import { createAuthI18n } from './createAuthI18n';

const translations = import.meta.glob<{ default: Record<string, string> }>(
  '../../../locales/*/{auth,authError,common,error,marketAuth,oauth}.json',
);

describe('createAuthI18n', () => {
  it.each(locales.filter((locale) => locale !== 'en-US'))(
    'loads all auth namespaces after switching from English to %s',
    async (locale) => {
      const { init, instance } = createAuthI18n('en-US');
      await init({ initAsync: false });
      const namespaces = ['auth', 'authError', 'common', 'error', 'marketAuth', 'oauth'];

      await instance.changeLanguage(locale);
      await instance.loadNamespaces(namespaces);

      for (const ns of namespaces) {
        const expected = await translations[`../../../locales/${locale}/${ns}.json`]();
        expect(instance.getResourceBundle(locale, ns)).toEqual(expected.default);
      }
    },
  );

  it('shows English immediately and resolves the initial browser locale', async () => {
    const { init, instance } = createAuthI18n('de-DE');
    await init({ initAsync: false });
    expect(instance.t('actions.retry', { ns: 'authError' })).toBe('Sign in again');
    await instance.loadNamespaces('authError');
    const expected = await translations['../../../locales/de-DE/authError.json']();
    expect(instance.t('actions.retry', { ns: 'authError' })).toBe(
      expected.default['actions.retry'],
    );
  });

  it.each([
    [
      'en-US',
      'This email belongs to a recently deleted account and can be used again in about 4 days. To sign up now, use a different email.',
    ],
    ['zh-CN', '该邮箱属于刚注销的账号，约 4 天后才能再次使用。如需现在注册，请换一个邮箱。'],
  ])('loads the deleted-account retry copy for %s', async (locale, expected) => {
    const { init, instance } = createAuthI18n(locale);

    await init({ initAsync: false });
    await instance.loadNamespaces('authError');

    expect(
      instance.t('codes.DELETED_ACCOUNT_EMAIL_WITH_RETRY_AFTER_DAYS', {
        count: 4,
        ns: 'authError',
      }),
    ).toBe(expected);
  });
});
