import { describe, expect, it, vi } from 'vitest';

import app from './index';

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
