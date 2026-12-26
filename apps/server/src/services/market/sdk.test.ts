import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMarketSDK, resolveMarketSDKBaseUrl } from './sdk';

const PUBLIC = 'https://market.example.com';
const INTERNAL = 'http://market.internal:3000';

const fetchMock = vi.fn();

const requestedUrls = () => fetchMock.mock.calls.map(([input]) => String(input));

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ connected: false, data: [], items: [] }), {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('createMarketSDK', () => {
  // The SDK owns path encoding for every caller that has no router-level check of its own.
  describe('identifiers that would re-route the request', () => {
    const PROBE = '../user/creds/kv?';

    it('refuses a dot segment in a slash-separated plugin identifier', async () => {
      const sdk = createMarketSDK();

      await expect(sdk.plugins.getPluginManifest({ identifier: PROBE })).rejects.toMatchObject({
        status: 400,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('keeps an agent identifier inside its own path segment', async () => {
      await createMarketSDK().agents.getAgentDetail(PROBE);

      expect(new URL(requestedUrls()[0]).pathname).toBe(
        `/api/v1/agents/detail/${encodeURIComponent(PROBE)}`,
      );
    });

    it('leaves an ordinary slash-separated plugin identifier unchanged', async () => {
      await createMarketSDK().plugins.getPluginManifest({ identifier: 'lobehub/web-search' });

      expect(new URL(requestedUrls()[0]).pathname).toBe(
        '/api/v1/plugins/lobehub/web-search/manifest',
      );
    });
  });

  describe('with MARKET_INTERNAL_URL', () => {
    beforeEach(() => {
      vi.stubEnv('MARKET_BASE_URL', PUBLIC);
      vi.stubEnv('MARKET_INTERNAL_URL', INTERNAL);
    });

    it('sends API requests to the internal origin', async () => {
      const sdk = createMarketSDK({ trustedClientToken: 'trust' });

      await sdk.plugins.getPluginList();

      expect(requestedUrls()).toHaveLength(1);
      expect(requestedUrls()[0].startsWith(`${INTERNAL}/api/`)).toBe(true);
    });

    it('keeps Market OIDC sign-in requests on the public origin', async () => {
      const sdk = createMarketSDK({ trustedClientToken: 'trust' });

      await sdk.auth.getUserInfo('access-token');

      expect(requestedUrls()).toEqual([`${PUBLIC}/lobehub-oidc/userinfo`]);
    });

    it('keeps connect requests on the public origin, since Market returns browser URLs from them', async () => {
      const sdk = createMarketSDK({ trustedClientToken: 'trust' });

      await sdk.connect.getStatus('github');

      expect(requestedUrls()).toHaveLength(1);
      expect(requestedUrls()[0].startsWith(`${PUBLIC}/api/`)).toBe(true);
    });

    it('builds client-facing URLs on the public origin', () => {
      const sdk = createMarketSDK();

      expect(sdk.marketSkills.getDownloadUrl('github.owner.repo', '1.0.0')).toBe(
        `${PUBLIC}/api/v1/skills/github.owner.repo/download?version=1.0.0`,
      );
      expect(
        sdk.getAssetImageUrl('6f1c2b1e-4c7a-4d0e-9a51-2f3b8c9d0e1f').startsWith(`${PUBLIC}/`),
      ).toBe(true);
      expect(sdk.getAssetInitialUrl('Lobe').startsWith(`${PUBLIC}/`)).toBe(true);
    });

    it('keeps the user auth headers on the public parts', async () => {
      const sdk = createMarketSDK({ accessToken: 'user-token', trustedClientToken: 'trust' });

      await sdk.connect.getStatus('github');

      const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer user-token');
      expect(headers['x-lobe-trust-token']).toBe('trust');
    });

    it('keeps the whole SDK on the public origin for client credentials', async () => {
      const sdk = createMarketSDK({ clientId: 'client', clientSecret: 'secret' });

      // M2M auth fetches an access token from `<baseURL>/oauth/token` first.
      await sdk.plugins.getPluginList().catch(() => {});

      expect(requestedUrls().length).toBeGreaterThan(0);
      expect(requestedUrls().every((url) => url.startsWith(`${PUBLIC}/`))).toBe(true);
    });
  });

  describe('resolveMarketSDKBaseUrl', () => {
    it('names the origin the SDK sends API requests to', () => {
      vi.stubEnv('MARKET_BASE_URL', PUBLIC);
      vi.stubEnv('MARKET_INTERNAL_URL', INTERNAL);

      expect(resolveMarketSDKBaseUrl()).toBe(INTERNAL);
      expect(resolveMarketSDKBaseUrl({ clientId: 'client', clientSecret: 'secret' })).toBe(PUBLIC);
    });
  });

  describe('without MARKET_INTERNAL_URL', () => {
    it('sends everything to MARKET_BASE_URL', async () => {
      vi.stubEnv('MARKET_BASE_URL', PUBLIC);
      vi.stubEnv('MARKET_INTERNAL_URL', '');
      const sdk = createMarketSDK();

      await sdk.plugins.getPluginList();
      await sdk.auth.getUserInfo('access-token');

      expect(requestedUrls().every((url) => url.startsWith(`${PUBLIC}/`))).toBe(true);
    });

    it('falls back to the official Market when MARKET_BASE_URL is unset too', async () => {
      vi.stubEnv('MARKET_BASE_URL', undefined);
      vi.stubEnv('MARKET_INTERNAL_URL', undefined);
      const sdk = createMarketSDK();

      await sdk.plugins.getPluginList();

      expect(requestedUrls()[0].startsWith('https://market.lobehub.com/api/')).toBe(true);
      expect(sdk.marketSkills.getDownloadUrl('a.b')).toBe(
        'https://market.lobehub.com/api/v1/skills/a.b/download',
      );
    });
  });
});
