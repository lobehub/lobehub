import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/server/router-hono/extensions', async () => {
  const { Hono } = await import('hono');
  return {
    honoExtensions: {
      middleware: [
        async (c: any, next: () => Promise<void>) => {
          await next();
          c.header('x-extension', 'on');
        },
      ],
      mounts: [
        {
          app: new Hono().all('*', (c) => c.text('cloud-workflows')),
          path: '/api/workflows/cloud',
          template: '/api/workflows/cloud/[[...route]]',
        },
      ],
      routes: {
        modules: {
          '/cloud/api/agent/relay/route.ts': { GET: () => new Response('cloud-relay') },
          '/cloud/api/version/route.ts': { GET: () => new Response('cloud-version') },
          '/cloud/cron/reset/route.ts': { GET: () => new Response('cloud-cron') },
        },
        root: '/cloud',
      },
    },
  };
});
vi.mock('./agent', () => ({ default: new Hono().all('*', (c) => c.text('agent')) }));
vi.mock('./workflows', () => ({ default: new Hono().all('*', (c) => c.text('workflows')) }));
vi.mock('./spa', () => ({ default: new Hono().get('*', (c) => c.text('spa')) }));

const { default: app, routeTemplates } = await import('./index');

describe('hosted build extensions', () => {
  it.each([
    ['/cron/reset', 'cloud-cron'],
    ['/api/version', 'cloud-version'],
    ['/api/agent/relay', 'cloud-relay'],
    ['/api/agent/run', 'agent'],
    ['/api/workflows/cloud/agent-delivery/settle-thread', 'cloud-workflows'],
    ['/api/workflows/task/run', 'workflows'],
  ])('serves %s from %s', async (path, body) => {
    const response = await app.request(path);

    expect(await response.text()).toBe(body);
    expect(response.headers.get('x-extension')).toBe('on');
  });

  it('labels the extension routes and mounts in the metrics', () => {
    expect(routeTemplates).toEqual(
      expect.arrayContaining(['/cron/reset', '/api/workflows/cloud/[[...route]]', '/api/version']),
    );
  });
});
