/**
 * @vitest-environment node
 */
import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LOBOT_SIGN_IN_STARTED_COOKIE,
  markLobotSignInStarted,
} from '@/libs/oidc-provider/lobotSignIn';

import { GET } from './route';

const mocks = vi.hoisted(() => ({
  authEnv: { AUTH_SECRET: 'test-auth-secret', ENABLE_OIDC: true },
  getInteractionDetails: vi.fn(),
  getInteractionResult: vi.fn(),
  getSession: vi.fn(),
  grantConsentPrompt: vi.fn(),
}));

vi.mock('debug', () => ({ default: () => vi.fn() }));
vi.mock('@/envs/auth', () => ({ authEnv: mocks.authEnv }));
vi.mock('@/auth', () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock('@/server/services/oidc', () => ({
  OIDCService: {
    initialize: vi.fn(async () => ({
      getInteractionDetails: mocks.getInteractionDetails,
      getInteractionResult: mocks.getInteractionResult,
      grantConsentPrompt: mocks.grantConsentPrompt,
    })),
  },
}));

const STARTED_AT = Date.now() - 60_000;

/** The cookie the proxy sets when it sends a signed-out Lobot authorization to sign in. */
const startedCookie = (state: string) => {
  const response = markLobotSignInStarted(
    new NextResponse(null),
    new URL(`https://lobehub.com/oidc/auth?client_id=lobot-desktop&state=${state}`),
    STARTED_AT,
  );
  return response.headers.get('set-cookie')!.split(';')[0];
};

const visit = (cookie?: string, search = '') =>
  GET(
    new NextRequest(`https://lobehub.com/oidc/lobot-sign-in/uid-1${search}`, {
      headers: cookie ? { cookie } : undefined,
    }),
    { params: Promise.resolve({ uid: 'uid-1' }) },
  );

const interaction = (prompt: string, clientId = 'lobot-desktop', accountId?: string) => ({
  uid: 'uid-1',
  params: { client_id: clientId, state: 's-1' },
  prompt: { details: {}, name: prompt },
  ...(accountId && { session: { accountId } }),
});

const sessionCreatedAt = (createdAt: number) => ({
  session: { createdAt: new Date(createdAt) },
  user: { id: 'user_1' },
});

describe('GET /oidc/lobot-sign-in/[uid]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authEnv.ENABLE_OIDC = true;
    mocks.getInteractionDetails.mockResolvedValue(interaction('login'));
    mocks.getSession.mockResolvedValue(sessionCreatedAt(STARTED_AT + 1000));
    mocks.getInteractionResult.mockResolvedValue('http://internal-host/oidc/auth/uid-1?x=1');
    mocks.grantConsentPrompt.mockResolvedValue('grant-1');
  });

  it('signs in, then authorizes, someone who signed in during this Lobot authorization', async () => {
    const cookie = startedCookie('s-1');

    const login = await visit(cookie);
    expect(mocks.getInteractionResult).toHaveBeenLastCalledWith('uid-1', {
      login: { accountId: 'user_1', remember: true },
    });
    expect(login.status).toBe(303);
    expect(login.headers.get('location')).toBe('/oidc/auth/uid-1?x=1');

    mocks.getInteractionDetails.mockResolvedValue(interaction('consent'));
    const consent = await visit(cookie);
    expect(mocks.grantConsentPrompt).toHaveBeenCalledWith('user_1', interaction('consent'));
    expect(mocks.getInteractionResult).toHaveBeenLastCalledWith('uid-1', {
      consent: { grantId: 'grant-1' },
    });
    expect(consent.headers.get('location')).toBe('/oidc/auth/uid-1?x=1');
    expect(consent.headers.get('set-cookie')).toContain(`${LOBOT_SIGN_IN_STARTED_COOKIE}=;`);
  });

  it('asks someone already signed in before the Lobot authorization to confirm', async () => {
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
      interaction('consent', 'lobot-desktop', 'user_2'),
    );

    const response = await visit(startedCookie('s-1'));

    expect(mocks.grantConsentPrompt).not.toHaveBeenCalled();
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
    mocks.getInteractionDetails.mockRejectedValue(new Error('interaction session not found'));

    expect((await visit(startedCookie('s-1'))).headers.get('location')).toBe(
      '/oauth/consent/uid-1',
    );
  });
});
