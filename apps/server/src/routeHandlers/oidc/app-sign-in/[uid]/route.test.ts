/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_SIGN_IN_STARTED_COOKIE, markAppSignInStarted } from '@/libs/oidc-provider/appSignIn';
import { InteractionNotFoundError } from '@/server/services/oidc/types';
import { createRouteRequest } from '@/server/utils/routeRequest';

import { GET } from './route';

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
  authorizeOIDCClientAccess: vi.fn(),
  authEnv: { AUTH_SECRET: 'test-auth-secret', ENABLE_OIDC: true },
  getInteractionDetails: vi.fn(),
  getInteractionResult: vi.fn(),
  getSession: vi.fn(),
  approveConsent: vi.fn(),
}));

vi.mock('debug', () => ({ default: () => vi.fn() }));
vi.mock('@/envs/auth', () => ({ authEnv: mocks.authEnv }));
vi.mock('@/auth', () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock('@/business/server/oidcClientAccess', () => ({
  authorizeOIDCClientAccess: mocks.authorizeOIDCClientAccess,
}));
vi.mock('@/server/services/oidc', () => ({
  OIDCService: {
    initialize: vi.fn(async () => ({
      getInteractionDetails: mocks.getInteractionDetails,
      getInteractionResult: mocks.getInteractionResult,
      approveConsent: mocks.approveConsent,
    })),
  },
}));

const STARTED_AT = Date.now() - 60_000;

/** The cookie the proxy sets when it sends a signed-out app authorization to sign in. */
const startedCookie = (state: string) => {
  const response = markAppSignInStarted(
    new Response(null),
    new URL(`https://lobehub.com/oidc/auth?client_id=example-desktop&state=${state}`),
    { now: STARTED_AT },
  );
  return response.headers.get('set-cookie')!.split(';')[0];
};

const visit = (cookie?: string, search = '') =>
  GET(
    createRouteRequest(`https://lobehub.com/oidc/app-sign-in/uid-1${search}`, {
      headers: cookie ? { cookie } : undefined,
    }),
    { params: Promise.resolve({ uid: 'uid-1' }) },
  );

const interaction = (prompt: string, clientId = 'example-desktop', accountId?: string) => ({
  uid: 'uid-1',
  params: { client_id: clientId, state: 's-1' },
  prompt: { details: {}, name: prompt },
  ...(accountId && { session: { accountId } }),
});

const sessionCreatedAt = (createdAt: number) => ({
  session: { createdAt: new Date(createdAt) },
  user: { id: 'user_1' },
});

describe('GET /oidc/app-sign-in/[uid]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authEnv.ENABLE_OIDC = true;
    mocks.getInteractionDetails.mockResolvedValue(interaction('login'));
    mocks.getSession.mockResolvedValue(sessionCreatedAt(STARTED_AT + 1000));
    mocks.getInteractionResult.mockResolvedValue('http://internal-host/oidc/auth/uid-1?x=1');
    mocks.approveConsent.mockResolvedValue('http://internal-host/oidc/auth/uid-1?x=2');
    mocks.authorizeOIDCClientAccess.mockResolvedValue({ allowed: true });
  });

  it('signs in, then authorizes, someone who signed in during this app authorization', async () => {
    const cookie = startedCookie('s-1');

    const login = await visit(cookie);
    expect(mocks.getInteractionResult).toHaveBeenLastCalledWith('uid-1', {
      login: { accountId: 'user_1', remember: true },
    });
    expect(login.status).toBe(303);
    expect(login.headers.get('location')).toBe('/oidc/auth/uid-1?x=1');

    mocks.getInteractionDetails.mockResolvedValue(interaction('consent'));
    const consent = await visit(cookie);
    expect(mocks.approveConsent).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.objectContaining({ name: 'consent' }) }),
      'user_1',
    );
    expect(consent.headers.get('location')).toBe('/oidc/auth/uid-1?x=2');
    expect(consent.headers.get('set-cookie')).toContain(`${APP_SIGN_IN_STARTED_COOKIE}=;`);
  });

  it('sends someone without access to the consent page to enter an access code', async () => {
    mocks.getInteractionDetails.mockResolvedValue(interaction('consent'));
    mocks.authorizeOIDCClientAccess.mockResolvedValue({ allowed: false, reason: 'codeRequired' });

    const response = await visit(startedCookie('s-1'));

    expect(mocks.authorizeOIDCClientAccess).toHaveBeenCalledWith({
      clientId: 'example-desktop',
      userId: 'user_1',
    });
    expect(mocks.approveConsent).not.toHaveBeenCalled();
    expect(mocks.getInteractionResult).not.toHaveBeenCalled();
    expect(response.headers.get('location')).toBe('/oauth/consent/uid-1');
  });

  it('asks someone already signed in before the app authorization to confirm', async () => {
    mocks.getSession.mockResolvedValue(sessionCreatedAt(STARTED_AT - 1000));

    const response = await visit(startedCookie('s-1'), '?hl=zh-CN');

    expect(mocks.getInteractionResult).not.toHaveBeenCalled();
    expect(response.headers.get('location')).toBe('/oauth/consent/uid-1?hl=zh-CN');
  });

  it('asks for confirmation without a record of this authorization', async () => {
    for (const cookie of [undefined, startedCookie('another-state')]) {
      const response = await visit(cookie);
      expect(response.headers.get('location')).toBe('/oauth/consent/uid-1');
    }
    expect(mocks.getInteractionResult).not.toHaveBeenCalled();
  });

  it('never finishes an interaction for another client', async () => {
    mocks.getInteractionDetails.mockResolvedValue(interaction('login', 'lobehub-desktop'));

    const response = await visit(startedCookie('s-1'));

    expect(mocks.getInteractionResult).not.toHaveBeenCalled();
    expect(response.headers.get('location')).toBe('/oauth/consent/uid-1');
  });

  it('asks for confirmation when the browser carries another interaction than the URL names', async () => {
    mocks.getInteractionDetails.mockResolvedValue({ ...interaction('login'), uid: 'uid-2' });

    const response = await visit(startedCookie('s-1'));

    expect(mocks.getInteractionResult).not.toHaveBeenCalled();
    expect(response.headers.get('location')).toBe('/oauth/consent/uid-1');
  });

  it('asks for confirmation when the provider session belongs to another account', async () => {
    mocks.getInteractionDetails.mockResolvedValue(
      interaction('consent', 'example-desktop', 'user_2'),
    );

    const response = await visit(startedCookie('s-1'));

    expect(mocks.approveConsent).not.toHaveBeenCalled();
    expect(response.headers.get('location')).toBe('/oauth/consent/uid-1');
  });

  it('asks for confirmation without a web session or on any other prompt', async () => {
    mocks.getSession.mockResolvedValueOnce(null);
    expect((await visit(startedCookie('s-1'))).headers.get('location')).toBe(
      '/oauth/consent/uid-1',
    );

    mocks.getInteractionDetails.mockResolvedValue(interaction('select_account'));
    expect((await visit(startedCookie('s-1'))).headers.get('location')).toBe(
      '/oauth/consent/uid-1',
    );
    expect(mocks.getInteractionResult).not.toHaveBeenCalled();
  });

  it('is not served when OIDC is off', async () => {
    mocks.authEnv.ENABLE_OIDC = false;

    expect((await visit(startedCookie('s-1'))).status).toBe(404);
  });

  it('falls back to the confirmation page when the interaction is gone', async () => {
    mocks.getInteractionDetails.mockRejectedValue(new InteractionNotFoundError());

    expect((await visit(startedCookie('s-1'))).headers.get('location')).toBe(
      '/oauth/consent/uid-1',
    );
  });
});
