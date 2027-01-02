import { afterEach, describe, expect, it, vi } from 'vitest';

import deAuthError from '../../../locales/de-DE/authError.json';
import deOAuth from '../../../locales/de-DE/oauth.json';
import jaAuthError from '../../../locales/ja-JP/authError.json';
import jaMarketAuth from '../../../locales/ja-JP/marketAuth.json';
import koAuthError from '../../../locales/ko-KR/authError.json';
import { createAuthI18n } from './createAuthI18n';

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('createAuthI18n', () => {
  it('shows bundled English until the initial locale loads', async () => {
    window.history.replaceState(null, '', '/auth-error');
    const { init, instance } = createAuthI18n('de-DE');

    await init({ initAsync: false });
    expect(instance.t('actions.retry', { ns: 'authError' })).toBe('Sign in again');
    await vi.waitFor(() =>
      expect(instance.t('actions.retry', { ns: 'authError' })).toBe(deAuthError['actions.retry']),
    );
  });

  it.each([
    ['/auth-error', 'ko-KR', koAuthError, false, false],
    ['/oauth/authorize', 'de-DE', deAuthError, true, false],
    ['/market-auth/authorize', 'ja-JP', jaAuthError, false, true],
  ] as const)(
    'loads the locale after switching on %s',
    async (path, locale, authError, oauth, market) => {
      window.history.replaceState(null, '', path);
      const { init, instance } = createAuthI18n('en-US');
      await init({ initAsync: false });
      const reload = vi.spyOn(instance, 'reloadResources');

      await instance.changeLanguage(locale);
      await reload.mock.results[0].value;

      expect(instance.t('actions.retry', { ns: 'authError' })).toBe(authError['actions.retry']);
      expect(instance.hasResourceBundle(locale, 'oauth')).toBe(oauth);
      expect(instance.hasResourceBundle(locale, 'marketAuth')).toBe(market);
      if (oauth) {
        expect(instance.t('authorizeError.backToHome', { ns: 'oauth' })).toBe(
          deOAuth['authorizeError.backToHome'],
        );
      }
      if (market) {
        expect(instance.t('authorize.confirm', { ns: 'marketAuth' })).toBe(
          jaMarketAuth['authorize.confirm'],
        );
      }
    },
  );
});
