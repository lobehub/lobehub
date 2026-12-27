import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { siteRules } from './siteRules';

const appWith = (env: Record<string, string | undefined> = {}) =>
  new Hono().use('*', siteRules(env)).all('*', (c) => c.text('ok'));

describe('siteRules redirects', () => {
  it.each([
    ['/login', '/signin', 308],
    ['/chat', '/', 308],
    ['/repos', '/files', 307],
    ['/community', '/marketplace', 308],
    ['/community/assistants', '/marketplace/agent', 308],
    ['/community/agent/abc', '/marketplace/agent/abc', 308],
    ['/discover/mcp/x', '/marketplace/mcp/x', 308],
    ['/manifest.json', '/manifest.webmanifest', 308],
    ['/sitemap/0.xml', 'https://lobehub.com/sitemap.xml', 308],
  ])('redirects %s to %s', async (from, to, status) => {
    const response = await appWith().request(from);

    expect(response.status).toBe(status);
    expect(response.headers.get('location')).toBe(to);
  });

  it('keeps the query on an in-app redirect', async () => {
    const response = await appWith().request('/login?callbackUrl=%2Fagent');

    expect(response.headers.get('location')).toBe('/signin?callbackUrl=%2Fagent');
  });

  it('leaves paths that only share a prefix alone', async () => {
    expect((await appWith().request('/community-guidelines')).status).toBe(200);
    expect((await appWith().request('/chatroom')).status).toBe(200);
  });
});

describe('siteRules headers', () => {
  it('marks /agent/* noindex, overriding the global x-robots-tag', async () => {
    expect((await appWith().request('/agent/agt_1')).headers.get('x-robots-tag')).toBe(
      'noindex, nofollow',
    );
    expect((await appWith().request('/settings')).headers.get('x-robots-tag')).toBe('all');
  });

  it('lets the app frame artboard files while every other page refuses to be framed', async () => {
    const app = appWith({ ENABLED_CSP: '1' });

    expect((await app.request('/settings')).headers.get('x-frame-options')).toBe('DENY');
    expect(
      (await app.request('/artboard-files/t/index.html')).headers.get('x-frame-options'),
    ).toBeNull();
    expect((await appWith().request('/settings')).headers.get('x-frame-options')).toBeNull();
  });

  it('keeps a handler sandbox policy and adds the framing directive to it', async () => {
    const app = new Hono()
      .use('*', siteRules({ ENABLED_CSP: '1' }))
      .get('/webapi/user/avatar/u1/attack.svg', (c) =>
        c.body('<svg/>', 200, {
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Content-Type': 'image/svg+xml',
        }),
      );

    const policy = (await app.request('/webapi/user/avatar/u1/attack.svg')).headers.get(
      'content-security-policy',
    );

    expect(policy).toBe("default-src 'none'; sandbox; frame-ancestors 'none';");
  });

  it('leaves a handler policy that already decides its framing alone', async () => {
    const app = new Hono()
      .use('*', siteRules({ ENABLED_CSP: '1' }))
      .get('/embed', (c) =>
        c.text('ok', 200, { 'Content-Security-Policy': "frame-ancestors 'self'" }),
      );

    expect((await app.request('/embed')).headers.get('content-security-policy')).toBe(
      "frame-ancestors 'self'",
    );
  });

  it('sets the framing policy on a response without one', async () => {
    expect(
      (await appWith({ ENABLED_CSP: '1' }).request('/settings')).headers.get(
        'content-security-policy',
      ),
    ).toBe("frame-ancestors 'none';");
  });

  it('serves the passkey association files as JSON', async () => {
    const response = await appWith().request('/.well-known/apple-app-site-association');

    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('cache-control')).toBe('public, max-age=3600');
  });

  it('marks fingerprinted images immutable', async () => {
    const response = await appWith().request('/static/app-images/logo.png');

    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(response.headers.get('cdn-cache-control')).toBe('public, max-age=31536000, immutable');
  });
});
