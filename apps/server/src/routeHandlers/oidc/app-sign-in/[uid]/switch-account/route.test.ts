/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InteractionNotFoundError } from '@/server/services/oidc/types';
import { createRouteRequest } from '@/server/utils/routeRequest';

import { POST } from './route';

/** An app with sign-in pages of its own; the open-source default lists none. */
vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  BUSINESS_OIDC_APP_SIGN_INS: [
    {
      appName: 'Example',
      clientIds: ['example-desktop', 'example-mobile'],
      signInPath: '/signin/example',
      signUpPath: '/signup/example',
    },
  ],
}));

const mocks = vi.hoisted(() => ({
  authEnv: { AUTH_SECRET: 'test-auth-secret', ENABLE_OIDC: true },
  clearCurrentOIDCSession: vi.fn(),
  getInteractionDetails: vi.fn(),
  handler: vi.fn(),
}));

vi.mock('debug', () => ({ default: () => vi.fn() }));
vi.mock('@lobechat/database', () => ({ serverDB: {} }));
vi.mock('@/envs/auth', () => ({ authEnv: mocks.authEnv }));
vi.mock('@/auth', () => ({ auth: { handler: mocks.handler } }));
vi.mock('@/libs/oidc-provider/session-cleanup', () => ({
  clearCurrentOIDCSession: mocks.clearCurrentOIDCSession,
}));
vi.mock('@/server/services/oidc', () => ({
  OIDCService: {
    initialize: vi.fn(async () => ({ getInteractionDetails: mocks.getInteractionDetails })),
  },
}));

const switchAccount = (headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) =>
  POST(
    createRouteRequest('https://lobehub.com/oidc/app-sign-in/uid-1/switch-account', {
      headers: { cookie: 'better-auth.session_token=abc; _session=s; _session.sig=x', ...headers },
      method: 'POST',
    }),
    { params: Promise.resolve({ uid: 'uid-1' }) },
  );

const appInteraction = {
  params: {
    client_id: 'example-desktop',
    code_challenge: 'c',
    redirect_uri: 'http://127.0.0.1:1234/callback',
    resource: ['https://a.example', 'https://b.example'],
    response_type: 'code',
    state: 's-1',
  },
  uid: 'uid-1',
};

describe('POST /oidc/app-sign-in/[uid]/switch-account', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authEnv.ENABLE_OIDC = true;
    mocks.getInteractionDetails.mockResolvedValue(appInteraction);
    mocks.handler.mockResolvedValue(
      new Response(null, {
        headers: [['set-cookie', 'better-auth.session_token=; Max-Age=0; Path=/']],
        status: 200,
      }),
    );
    mocks.clearCurrentOIDCSession.mockImplementation(async (_db, context) => {
      context.setCookie('_session', '', { expires: new Date(0), httpOnly: true, path: '/' });
      return true;
    });
  });

  it('signs out of both sessions and restarts the same app authorization', async () => {
    const response = await switchAccount();

    const signOut: Request = mocks.handler.mock.calls[0][0];
    expect(new URL(signOut.url).pathname).toBe('/api/auth/sign-out');
    expect(signOut.method).toBe('POST');
    expect(response.status).toBe(303);
    const cookies = response.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith('better-auth.session_token=;'))).toBe(true);
    expect(cookies.some((c) => c.startsWith('_session=;'))).toBe(true);

    const location = new URL(response.headers.get('location')!, 'https://lobehub.com');
    expect(location.pathname).toBe('/oidc/auth');
    expect(location.searchParams.get('state')).toBe('s-1');
    expect(location.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:1234/callback');
    expect(location.searchParams.getAll('resource')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });

  it('refuses a form posted from another site', async () => {
    const response = await switchAccount({ 'sec-fetch-site': 'same-site' });

    expect(response.status).toBe(403);
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it('keeps the user signed in when the sign-out is refused', async () => {
    mocks.handler.mockResolvedValue(new Response(null, { status: 403 }));

    const response = await switchAccount();

    expect(response.headers.get('location')).toBe('/oauth/consent/uid-1');
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(mocks.clearCurrentOIDCSession).not.toHaveBeenCalled();
  });

  it('restarts the authorization of a client without app sign-in pages, such as Desktop', async () => {
    mocks.getInteractionDetails.mockResolvedValue({
      params: { ...appInteraction.params, client_id: 'lobehub-desktop' },
      uid: 'uid-1',
    });

    const response = await switchAccount();

    expect(mocks.handler).toHaveBeenCalledTimes(1);
    const location = new URL(response.headers.get('location')!, 'https://lobehub.com');
    expect(location.pathname).toBe('/oidc/auth');
    expect(location.searchParams.get('client_id')).toBe('lobehub-desktop');
    expect(location.searchParams.get('state')).toBe('s-1');
  });

  it('keeps a device-flow sign-in on the confirmation page, signed in', async () => {
    mocks.getInteractionDetails.mockResolvedValue({
      deviceCode: 'device-code-jti',
      params: { client_id: 'lobehub-cli', scope: 'openid' },
      uid: 'uid-1',
    });

    const response = await switchAccount();

    expect(response.headers.get('location')).toBe('/oauth/consent/uid-1');
    expect(mocks.handler).not.toHaveBeenCalled();
    expect(mocks.clearCurrentOIDCSession).not.toHaveBeenCalled();
  });

  it('keeps the user signed in when the form names another interaction', async () => {
    mocks.getInteractionDetails.mockResolvedValue({ ...appInteraction, uid: 'uid-2' });

    const response = await switchAccount();

    expect(response.headers.get('location')).toBe('/oauth/consent/uid-1');
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it('keeps the user signed in when the authorization is gone', async () => {
    mocks.getInteractionDetails.mockRejectedValue(new InteractionNotFoundError());

    const response = await switchAccount();

    expect(mocks.handler).not.toHaveBeenCalled();
    expect(response.headers.get('location')).toBe('/oauth/consent/uid-1');
  });

  it('is not served when OIDC is off', async () => {
    mocks.authEnv.ENABLE_OIDC = false;

    expect((await switchAccount()).status).toBe(404);
  });
});
