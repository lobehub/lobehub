import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { auth } from '@/auth';

import { oidcSignInGate } from './oidcSignInGate';

vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  BUSINESS_OIDC_APP_SIGN_INS: [
    {
      appName: 'Example',
      clientIds: ['example-desktop'],
      signInPath: '/signin/example',
      signUpPath: '/signup/example',
    },
  ],
}));
vi.mock('@/auth', () => ({ auth: { api: { getSession: vi.fn() } } }));
vi.mock('@/server/router-hono/extensions', () => ({
  honoExtensions: { middleware: [], mounts: [], publicPaths: [/^\/oidc\/callback\/example$/] },
}));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.example.com' } }));
vi.mock('@/envs/auth', async (importOriginal) => {
  const { authEnv } = await importOriginal<{ authEnv: Record<string, unknown> }>();
  return { authEnv: { ...authEnv, AUTH_SECRET: 'test-auth-secret' } };
});

const app = new Hono().use('/oidc/*', oidcSignInGate()).all('*', (c) => c.text('handler'));

beforeEach(() => {
  vi.mocked(auth.api.getSession).mockReset();
});

describe('oidcSignInGate', () => {
  it.each([
    '/oidc/.well-known/openid-configuration',
    '/oidc/jwks',
    '/oidc/me',
    '/oidc/acceptance/callback?error=invalid_target&state=s',
    '/oidc/token/revocation',
    '/oidc/token/introspection',
    '/oidc/reg',
    '/oidc/interaction/uid-1',
  ])('serves %s without looking up a session', async (path) => {
    const response = await app.request(path);

    expect(await response.text()).toBe('handler');
    expect(auth.api.getSession).not.toHaveBeenCalled();
  });

  it.each(['POST', 'OPTIONS'])('lets a device %s its authorization request', async (method) => {
    const response = await app.request('/oidc/device/auth', { method });

    expect(await response.text()).toBe('handler');
    expect(auth.api.getSession).not.toHaveBeenCalled();
  });

  it.each(['GET', 'HEAD'])(
    'sends a signed-out browser that opens the device endpoint (%s) to sign in',
    async (method) => {
      vi.mocked(auth.api.getSession).mockResolvedValue(null);

      const response = await app.request('/oidc/device/auth', { method });

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get('location')!);
      expect(location.pathname).toBe('/signin');
      expect(new URL(location.searchParams.get('callbackUrl')!).pathname).toBe('/oidc/device/auth');
    },
  );

  it('lets a signed-out browser reach a path the hosted build lists as public', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);

    expect(await (await app.request('/oidc/callback/example')).text()).toBe('handler');
  });

  it('lets a signed-in browser reach the authorization endpoint', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id: 'u1' } } as any);

    expect(await (await app.request('/oidc/auth?client_id=lca_1')).text()).toBe('handler');
  });

  it('sends a signed-out app authorization to the app entry page and marks the start', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);

    const response = await app.request(
      '/oidc/auth?client_id=example-desktop&response_type=code&state=s-1&hl=ja-JP',
    );

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location')!);
    expect(location.origin + location.pathname).toBe('https://app.example.com/signin/example');
    expect(location.searchParams.get('hl')).toBe('ja-JP');
    const callback = new URL(location.searchParams.get('callbackUrl')!);
    expect(callback.pathname).toBe('/oidc/auth');
    expect(callback.searchParams.get('client_id')).toBe('example-desktop');
    expect(response.headers.get('set-cookie')).toContain('oidc_app_sign_in_started=');
  });

  it('sends any other signed-out authorization to the LobeHub sign-in without a marker', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);

    const response = await app.request('/oidc/auth?client_id=lca_1&response_type=code');

    expect(new URL(response.headers.get('location')!).pathname).toBe('/signin');
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});
