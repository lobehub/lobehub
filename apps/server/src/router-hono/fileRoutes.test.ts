import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import type { RouteRequest } from '../utils/routeRequest';
import {
  compileRouteModules,
  compileRoutePath,
  compileRouteTrees,
  fileRoutes,
  matchRoute,
  routePathOf,
} from './fileRoutes';

const echo =
  (name: string) =>
  async (request: Request, { params }: { params: Promise<object> }) =>
    Response.json({
      name,
      params: await params,
      pathname: (request as RouteRequest).nextUrl.pathname,
    });

const app = new Hono()
  .use(
    '*',
    fileRoutes(
      compileRouteModules(
        {
          '/r/api/auth/[...all]/route.ts': { GET: echo('auth'), POST: echo('auth-post') },
          '/r/api/v1/[[...route]]/route.ts': { GET: echo('v1') },
          '/r/oidc/[...oidc]/route.ts': { GET: echo('oidc-catch-all') },
          '/r/oidc/consent/route.ts': { POST: echo('consent') },
          '/r/oidc/interaction/[uid]/route.ts': { GET: echo('interaction') },
          '/r/webapi/user/avatar/[id]/[image]/route.ts': { GET: echo('avatar') },
        },
        '/r',
      ),
    ),
  )
  .all('*', (c) => c.text('fallthrough'));

describe('fileRoutes', () => {
  it('matches a static segment before a catch-all sibling', async () => {
    const response = await app.request('/oidc/consent', { method: 'POST' });

    expect((await response.json()).name).toBe('consent');
  });

  it('passes decoded dynamic params and keeps the request url on nextUrl', async () => {
    const response = await app.request('/webapi/user/avatar/u%201/a.png');

    expect(await response.json()).toEqual({
      name: 'avatar',
      params: { id: 'u 1', image: 'a.png' },
      pathname: '/webapi/user/avatar/u%201/a.png',
    });
  });

  it('collects catch-all segments as an array', async () => {
    const response = await app.request('/api/auth/sign-in/email', { method: 'POST' });

    expect((await response.json()).params).toEqual({ all: ['sign-in', 'email'] });
  });

  it('lets an optional catch-all match its bare path', async () => {
    expect((await (await app.request('/api/v1')).json()).params).toEqual({});
    expect((await (await app.request('/api/v1/agents/1')).json()).params).toEqual({
      route: ['agents', '1'],
    });
  });

  it('does not let a required catch-all match its bare path', async () => {
    expect(await (await app.request('/api/auth')).text()).toBe('fallthrough');
  });

  it('answers HEAD with the GET handler and an unknown method with 405', async () => {
    expect((await app.request('/oidc/interaction/u1', { method: 'HEAD' })).status).toBe(200);

    const response = await app.request('/oidc/consent');
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });

  it('falls through when no route matches', async () => {
    expect(await (await app.request('/agent/agt_1')).text()).toBe('fallthrough');
  });

  it('exposes request cookies the way route handlers read them', async () => {
    const route = compileRouteModules(
      {
        '/r/c/route.ts': {
          GET: (request: RouteRequest) =>
            Response.json({ token: request.cookies.get('token')?.value ?? null }),
        },
      },
      '/r',
    );
    const response = await new Hono()
      .use('*', fileRoutes(route))
      .request('/c', { headers: { cookie: 'a=1; token=x%20y' } });

    expect(await response.json()).toEqual({ token: 'x y' });
  });
});

describe('matchRoute', () => {
  it('rejects paths longer than a route without a catch-all', () => {
    expect(
      matchRoute(compileRoutePath('/oidc/interaction/[uid]'), '/oidc/interaction/u/x'),
    ).toBeUndefined();
  });
});

describe('compileRouteTrees', () => {
  it('lets a later tree replace a route at the same path and keeps the rest ordered', async () => {
    const routes = compileRouteTrees([
      {
        modules: {
          '/oss/oidc/[...oidc]/route.ts': { GET: echo('oss-catch-all') },
          '/oss/oidc/consent/route.ts': { GET: echo('oss-consent') },
        },
        root: '/oss',
      },
      {
        modules: {
          '/cloud/oidc/[...oidc]/route.ts': { GET: echo('cloud-catch-all') },
          '/cloud/cron/reset/route.ts': { GET: echo('cloud-cron') },
        },
        root: '/cloud',
      },
    ]);
    const treeApp = new Hono().use('*', fileRoutes(routes));

    const paths = routes.map((route) => route.path);
    expect(paths).toHaveLength(3);
    expect(paths.indexOf('/oidc/consent')).toBeLessThan(paths.indexOf('/oidc/[...oidc]'));
    expect((await (await treeApp.request('/oidc/consent')).json()).name).toBe('oss-consent');
    expect((await (await treeApp.request('/oidc/auth')).json()).name).toBe('cloud-catch-all');
    expect((await (await treeApp.request('/cron/reset')).json()).name).toBe('cloud-cron');
  });
});

describe('routePathOf', () => {
  it('serves the well-known directory at /.well-known, which bundler globs never enter', () => {
    expect(routePathOf('/root/well-known/oauth-protected-resource/mcp/route.ts', '/root')).toBe(
      '/.well-known/oauth-protected-resource/mcp',
    );
    expect(routePathOf('/root/api/well-known/route.ts', '/root')).toBe('/api/well-known');
  });
});
