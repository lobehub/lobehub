// The route lives under `.well-known`, a dot directory vitest excludes, so its test sits here.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createRouteRequest, type RouteRequest } from '@/server/utils/routeRequest';

const oidcHandler = vi.hoisted(() => vi.fn());

vi.mock('@/server/routeHandlers/oidc/[...oidc]/route', () => ({ GET: oidcHandler }));
const auth = vi.hoisted(() => ({ OIDC_ISSUER_ORIGIN: undefined as string | undefined }));

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.lobehub.com' } }));
vi.mock('@/envs/auth', () => ({ authEnv: auth }));

const { GET: getAuthorizationServerMetadata } =
  await import('@/server/routeHandlers/.well-known/oauth-authorization-server/oidc/route');

const DISCOVERY = {
  authorization_endpoint: 'https://app.lobehub.com/oidc/auth',
  issuer: 'https://app.lobehub.com/oidc',
  token_endpoint: 'https://app.lobehub.com/oidc/token',
};

beforeEach(() => oidcHandler.mockReset());

describe('GET /.well-known/oauth-authorization-server/oidc', () => {
  it("serves the provider's own discovery document for the issuer", async () => {
    oidcHandler.mockResolvedValue(Response.json(DISCOVERY));

    const res = await getAuthorizationServerMetadata(
      createRouteRequest('https://app.lobehub.com/.well-known/oauth-authorization-server/oidc'),
    );

    expect(await res.json()).toEqual(DISCOVERY);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const forwarded = oidcHandler.mock.calls[0]![0] as RouteRequest;
    expect(forwarded.url).toBe('https://app.lobehub.com/oidc/.well-known/openid-configuration');
  });

  it('asks the provider for the issuer on OIDC_ISSUER_ORIGIN', async () => {
    oidcHandler.mockResolvedValue(Response.json(DISCOVERY));
    auth.OIDC_ISSUER_ORIGIN = 'https://lobehub.com';
    try {
      await getAuthorizationServerMetadata(
        createRouteRequest('https://lobehub.com/.well-known/oauth-authorization-server/oidc'),
      );

      const forwarded = oidcHandler.mock.calls[0]![0] as RouteRequest;
      expect(forwarded.url).toBe('https://lobehub.com/oidc/.well-known/openid-configuration');
    } finally {
      auth.OIDC_ISSUER_ORIGIN = undefined;
    }
  });

  it('answers 404 like the provider when OIDC is disabled', async () => {
    oidcHandler.mockResolvedValue(new Response('OIDC is not enabled', { status: 404 }));

    const res = await getAuthorizationServerMetadata(
      createRouteRequest('https://app.lobehub.com/.well-known/oauth-authorization-server/oidc'),
    );

    expect(res.status).toBe(404);
  });
});
