import { afterEach, describe, expect, it, vi } from 'vitest';

import app, { routeTemplates } from './index';

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => ({}) }));

// With it, the server answers LobeHub's other services, though not here.
vi.hoisted(() => {
  process.env.INTERNAL_RPC_PORT = '3313';
  process.env.INTERNAL_RPC_TOKENS = `oidc=${'x'.repeat(32)}`;
});

vi.mock('./agent', () => ({
  default: { fetch: () => new Response('agent') },
}));
vi.mock('./workflows', () => ({
  default: { fetch: () => new Response('workflows') },
}));
vi.mock('./composio', () => ({
  default: { fetch: () => new Response('composio') },
}));
vi.mock('./devtools', () => ({
  default: { fetch: () => new Response('devtools') },
}));
vi.mock('./webhooks', () => ({
  default: { fetch: () => new Response('webhooks') },
}));
vi.mock('../routeHandlers/api/version/route', () => ({
  GET: () => new Response('version'),
}));
vi.mock('../routeHandlers/well-known/oauth-protected-resource/api/v1/route', () => ({
  GET: () => new Response('protected-resource'),
}));
vi.mock('./spa', async () => {
  const { Hono } = await import('hono');
  return { default: new Hono().get('*', (c) => c.text('spa')) };
});
vi.mock('./trpc/async', () => ({
  default: { fetch: () => new Response('async') },
}));
vi.mock('./trpc/lambda', () => ({
  default: { fetch: () => new Response('lambda') },
}));
vi.mock('./trpc/mobile', () => ({
  default: { fetch: () => new Response('mobile') },
}));
vi.mock('./trpc/tools', () => ({
  default: { fetch: () => new Response('tools') },
}));

describe('standalone Hono routes', () => {
  it('does not serve the internal services, which have a port of their own', async () => {
    const response = await app.request('/lobehub.oidc.v1.HostService/ResolveAccount', {
      method: 'POST',
    });

    expect(response.status).toBe(404);
  });

  it('applies the site redirects before any route', async () => {
    const response = await app.request('/login');

    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe('/signin');
  });

  it.each([
    ['/trpc/async/healthcheck', 'async'],
    ['/trpc/lambda/healthcheck', 'lambda'],
    ['/trpc/mobile/healthcheck', 'mobile'],
    ['/trpc/tools/healthcheck', 'tools'],
    ['/api/agent', 'agent'],
    ['/api/agent/run', 'agent'],
    ['/api/workflows/task/run', 'workflows'],
    ['/api/composio/oauth/callback', 'composio'],
    ['/api/dev/agent-tracing', 'devtools'],
    ['/api/webhooks/logto', 'webhooks'],
    ['/agent/agt_1', 'spa'],
    ['/api/version', 'version'],
    ['/.well-known/oauth-protected-resource/api/v1', 'protected-resource'],
  ])('forwards %s to its sub app', async (path, expected) => {
    const response = await app.request(path);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(expected);
  });
});

describe('the service of the execution engine', () => {
  const token = 's'.repeat(32);
  const call = (method: string, authorization = `Bearer ${token}`) =>
    app.request(`/lobehub.loop.v1.${method}`, {
      body: '{}',
      headers: { authorization, 'content-type': 'application/json' },
      method: 'POST',
    });
  const enable = () => {
    for (const [key, value] of Object.entries({
      APP_URL: 'http://localhost:3010',
      LOOP_DEPLOYMENT_ID: 'local',
      LOOP_ENABLED_AGENTS: 'test',
      LOOP_ENABLED_USERS: 'owner',
      LOOP_GATEWAY_JWT_SECRET: 'j'.repeat(32),
      LOOP_GATEWAY_URL: 'http://localhost:8001/',
      LOOP_SERVICE_TOKEN: token,
      LOOP_WORKER_URL: 'http://localhost:8002/',
    }))
      vi.stubEnv(key, value);
  };
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('answers the engine and nobody else', async () => {
    expect((await call('HostService/OnTurnEvent')).status).toBe(404);
    enable();
    expect((await call('HostService/OnTurnEvent', 'Bearer other')).status).toBe(401);
    const response = await call('HostService/OnTurnEvent');
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'invalid_argument' });
    expect((await call('HostService/Other')).status).toBe(404);
  });

  it('is the only one, and known to the hosted build', async () => {
    enable();
    for (const method of [
      'ActionService/Claim',
      'AdapterService/StreamModel',
      'LeaseService/Acquire',
      'TraceService/Append',
    ])
      expect((await call(method)).status).toBe(404);
    expect(routeTemplates.filter((path) => path.startsWith('/lobehub.'))).toEqual([
      '/lobehub.loop.v1.HostService/[...route]',
    ]);
  });
});
