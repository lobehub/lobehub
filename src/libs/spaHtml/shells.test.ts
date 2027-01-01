// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderMainShell } from './shells';

vi.mock('@/libs/i18n/serverTranslation', () => ({
  translation: async () => ({ t: (key: string) => key }),
}));
vi.mock('@/server/globalConfig/getServerAuthConfig', () => ({ getServerAuthConfig: vi.fn() }));
vi.mock('./serverConfig', () => ({ buildMainSpaConfig: async () => ({ featureFlags: {} }) }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('main SPA document', () => {
  it.each([false, true])(
    'is private and independent of the request identity (mobile=%s)',
    async (isMobile) => {
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubGlobal(
        'fetch',
        async () =>
          new Response(
            '<html><head><!--SEO_META--><script>window.__SERVER_CONFIG__ = undefined; /* SERVER_CONFIG */</script></head><body></body></html>',
          ),
      );
      const render = async (userId: string) => {
        const legacyOptions = {
          bootstrap: Promise.resolve({
            userState: { userId, settings: { keyVaults: 'test-vault' } },
          }),
          isMobile,
          locale: 'en-US',
        };
        const response = await renderMainShell(legacyOptions);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        return response.text();
      };
      const page = await render('alice');
      expect(page).toBe(await render('bob'));
      expect(page).not.toMatch(/alice|test-vault|__SPA_BOOTSTRAP__/);
      expect(page).toContain('"isMobile":' + isMobile);
    },
  );
});
