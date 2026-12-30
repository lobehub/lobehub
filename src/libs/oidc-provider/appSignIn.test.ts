/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { interactionPathFor } from './acceptanceReview';
import {
  APP_SIGN_IN_STARTED_COOKIE,
  markAppSignInStarted,
  signedInDuringAppAuthorization,
} from './appSignIn';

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

vi.mock('@/envs/auth', () => ({ authEnv: { AUTH_SECRET: 'test-auth-secret' } }));

const STARTED_AT = Date.parse('2026-12-09T10:00:00Z');

const cookieFor = (authorization: string) => {
  const response = markAppSignInStarted(new Response(null), new URL(authorization), {
    now: STARTED_AT,
  });
  const header = response.headers.get('set-cookie');
  if (!header) return undefined;
  expect(header).toContain('HttpOnly');
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';', 1)[0]!)
    .find((pair) => pair.startsWith(`${APP_SIGN_IN_STARTED_COOKIE}=`))
    ?.slice(APP_SIGN_IN_STARTED_COOKIE.length + 1);
};

const APP_AUTH = 'https://lobehub.com/oidc/auth?client_id=example-desktop&state=s-1';

describe('markAppSignInStarted', () => {
  it('marks a app authorization with its state, over HTTPS only when served over HTTPS', () => {
    const response = markAppSignInStarted(new Response(null), new URL(APP_AUTH));
    expect(response.headers.get('set-cookie')).toMatch(
      new RegExp(`^${APP_SIGN_IN_STARTED_COOKIE}=.+; Secure`),
    );
  });

  it('marks an authorization that began on the domain of the OIDC service', () => {
    const cookie = cookieFor(
      'https://lobehub.com/oidc/app-sign-in/uid-1?client_id=example-desktop&state=s-1',
    );
    vi.useFakeTimers({ now: STARTED_AT + 60_000 });
    const authorization = { clientId: 'example-desktop', cookie, sessionCreatedAt: new Date() };
    expect(signedInDuringAppAuthorization({ ...authorization, state: 's-1' })).toBe(true);
    expect(signedInDuringAppAuthorization({ ...authorization, state: 's-2' })).toBe(false);
    vi.useRealTimers();
  });

  it('scopes the mark to a shared cookie domain when asked', () => {
    const response = markAppSignInStarted(new Response(null), new URL(APP_AUTH), {
      cookieDomain: '.lobehub.com',
    });
    expect(response.headers.get('set-cookie')).toContain('Domain=.lobehub.com');
  });

  it('leaves other clients, other paths and a missing state unmarked', () => {
    expect(cookieFor('https://lobehub.com/oidc/auth?client_id=lobehub-desktop&state=s')).toBe(
      undefined,
    );
    expect(cookieFor('https://lobehub.com/settings?client_id=example-desktop&state=s')).toBe(
      undefined,
    );
    expect(cookieFor('https://lobehub.com/oidc/auth?client_id=example-mobile')).toBe(undefined);
  });
});

describe('signedInDuringAppAuthorization', () => {
  const cookie = cookieFor(APP_AUTH);
  const later = new Date(STARTED_AT + 60_000);
  const desktop = { clientId: 'example-desktop' };

  afterEach(() => {
    vi.useRealTimers();
  });

  it('accepts a session created after this authorization sent the browser to sign in', () => {
    vi.useFakeTimers({ now: STARTED_AT + 2 * 60_000 });
    expect(
      signedInDuringAppAuthorization({
        ...desktop,
        cookie,
        sessionCreatedAt: later,
        state: 's-1',
      }),
    ).toBe(true);
  });

  it('stops accepting once the record is older than half an hour', () => {
    vi.useFakeTimers({ now: STARTED_AT + 31 * 60_000 });
    const justNow = new Date(STARTED_AT + 30 * 60_000);
    expect(
      signedInDuringAppAuthorization({
        ...desktop,
        cookie,
        sessionCreatedAt: justNow,
        state: 's-1',
      }),
    ).toBe(false);
  });

  it('rejects a session created minutes before this visit, e.g. a sign-in elsewhere', () => {
    vi.useFakeTimers({ now: STARTED_AT + 7 * 60_000 });
    expect(
      signedInDuringAppAuthorization({
        ...desktop,
        cookie,
        sessionCreatedAt: later,
        state: 's-1',
      }),
    ).toBe(false);
  });

  it('rejects the record of another client of the app', () => {
    vi.useFakeTimers({ now: STARTED_AT + 2 * 60_000 });
    expect(
      signedInDuringAppAuthorization({
        clientId: 'example-mobile',
        cookie,
        sessionCreatedAt: later,
        state: 's-1',
      }),
    ).toBe(false);
  });

  it('rejects a session that already existed, another authorization, or no record', () => {
    vi.useFakeTimers({ now: STARTED_AT + 2 * 60_000 });
    const before = new Date(STARTED_AT - 1);
    expect(
      signedInDuringAppAuthorization({
        ...desktop,
        cookie,
        sessionCreatedAt: before,
        state: 's-1',
      }),
    ).toBe(false);
    expect(
      signedInDuringAppAuthorization({
        ...desktop,
        cookie,
        sessionCreatedAt: later,
        state: 's-2',
      }),
    ).toBe(false);
    expect(
      signedInDuringAppAuthorization({
        ...desktop,
        cookie: undefined,
        sessionCreatedAt: later,
        state: 's-1',
      }),
    ).toBe(false);
    expect(
      signedInDuringAppAuthorization({
        ...desktop,
        cookie: '{bad',
        sessionCreatedAt: later,
        state: 's-1',
      }),
    ).toBe(false);
  });

  it('rejects a record the server did not sign, such as one written from another subdomain', () => {
    vi.useFakeTimers({ now: STARTED_AT + 2 * 60_000 });
    const [payload, signature] = cookie!.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ at: STARTED_AT, clientId: 'example-desktop', state: 's-2' }),
    ).toString('base64url');
    for (const forged of [
      JSON.stringify({ at: STARTED_AT, clientId: 'example-desktop', state: 's-1' }),
      `${forgedPayload}.${signature}`,
      `${payload}.${signature.slice(0, -2)}xx`,
      payload,
    ]) {
      expect(
        signedInDuringAppAuthorization({
          ...desktop,
          cookie: forged,
          sessionCreatedAt: later,
          state: 's-1',
        }),
      ).toBe(false);
    }
    expect(
      signedInDuringAppAuthorization({
        ...desktop,
        cookie: `${forgedPayload}.${signature}`,
        sessionCreatedAt: later,
        state: 's-2',
      }),
    ).toBe(false);
  });
});

describe('interactionPathFor', () => {
  it('routes both prompts of an app with its own sign-in pages to the app sign-in route', () => {
    expect(interactionPathFor('example-desktop', 'login', 'u1')).toBe('/oidc/app-sign-in/u1');
    expect(interactionPathFor('example-mobile', 'consent', 'u1')).toBe('/oidc/app-sign-in/u1');
    expect(interactionPathFor('lobehub-desktop', 'login', 'u1')).toBe('/oauth/consent/u1');
  });
});
