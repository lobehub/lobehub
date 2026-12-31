import { afterEach, describe, expect, it, vi } from 'vitest';

import { LANDING_LOAD_BEACON_SCRIPT } from '../app/lib/landingLoadBeacon';
import { SERVER_CONFIG_PLACEHOLDER } from '../app/lib/serverConfig';
import worker from './app';

const sampleDocument = `<!doctype html><html lang="en-US"><head><meta name="robots" content="noindex, nofollow"/><script>${SERVER_CONFIG_PLACEHOLDER}</script><script>${LANDING_LOAD_BEACON_SCRIPT}</script></head><body></body></html>`;

describe('auth worker serveDocument', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['/signin', '/signup', '/signin/lobot', '/oauth/consent/abc'])(
    'returns X-Robots-Tag: noindex, nofollow on %s HTML responses',
    async (pathname) => {
      const assetsFetch = vi.fn(async () => new Response(sampleDocument, { status: 200 }));
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ analyticsConfig: { posthog: { key: 'ph-key' } } }), {
          headers: { 'Content-Type': 'application/json' },
          status: 200,
        }),
      );

      const response = await worker.fetch(new Request(`https://lobehub.com${pathname}`), {
        ASSETS: { fetch: assetsFetch },
        AUTH_API_BASE: 'https://app.lobehub.com',
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
      expect(response.headers.get('Cache-Control')).toBe('no-cache');
      expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');

      const html = await response.text();
      const configIndex = html.indexOf('window.__SERVER_CONFIG__ = {"analyticsConfig":');
      const beaconIndex = html.indexOf('app_html_received');
      expect(configIndex).toBeGreaterThan(-1);
      expect(beaconIndex).toBeGreaterThan(configIndex);
    },
  );

  it('serves the localized SPA fallback document with X-Robots-Tag', async () => {
    const assetsFetch = vi.fn(
      async (_request: Request) => new Response(sampleDocument, { status: 200 }),
    );

    const response = await worker.fetch(
      new Request('https://lobehub.com/oauth/consent/abc', {
        headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' },
      }),
      {
        ASSETS: { fetch: assetsFetch },
      },
    );

    expect(assetsFetch).toHaveBeenCalledTimes(1);
    const assetRequest = assetsFetch.mock.calls[0]?.[0];
    expect(assetRequest).toBeDefined();
    expect(new URL(assetRequest!.url).pathname).toBe('/__i18n/zh-CN/index.html');
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
  });

  it('forwards POST /webapi/handoff to AUTH_API_BASE', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204 }));
    const assetsFetch = vi.fn();

    const response = await worker.fetch(
      new Request('https://lobehub.com/webapi/handoff', {
        body: 'data=e30%3D',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        method: 'POST',
      }),
      {
        ASSETS: { fetch: assetsFetch },
        AUTH_API_BASE: 'https://app.lobehub.com',
      },
    );

    expect(response.status).toBe(204);
    expect(assetsFetch).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const forwarded = fetchSpy.mock.calls[0]?.[0] as Request;
    expect(forwarded.url).toBe('https://app.lobehub.com/webapi/handoff');
    expect(forwarded.method).toBe('POST');
  });

  it('passes through non-OK asset responses unchanged', async () => {
    const assetsFetch = vi.fn(async () => new Response('Not found', { status: 404 }));

    const response = await worker.fetch(new Request('https://lobehub.com/signin'), {
      ASSETS: { fetch: assetsFetch },
    });

    expect(response.status).toBe(404);
  });
});
