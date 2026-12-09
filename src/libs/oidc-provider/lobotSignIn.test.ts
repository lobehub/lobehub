/**
 * @vitest-environment node
 */
import { NextResponse } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { interactionPathFor } from './acceptanceReview';
import {
  LOBOT_SIGN_IN_STARTED_COOKIE,
  markLobotSignInStarted,
  signedInDuringLobotAuthorization,
} from './lobotSignIn';

vi.mock('@/envs/auth', () => ({ authEnv: { AUTH_SECRET: 'test-auth-secret' } }));

const STARTED_AT = Date.parse('2026-12-09T10:00:00Z');

const cookieFor = (authorization: string) => {
  const response = markLobotSignInStarted(
    new NextResponse(null),
    new URL(authorization),
    STARTED_AT,
  );
  const header = response.headers.get('set-cookie');
  if (!header) return undefined;
  expect(header).toContain('HttpOnly');
  return response.cookies.get(LOBOT_SIGN_IN_STARTED_COOKIE)?.value;
};

const LOBOT_AUTH = 'https://lobehub.com/oidc/auth?client_id=lobot-desktop&state=s-1';

describe('markLobotSignInStarted', () => {
  it('marks a Lobot authorization with its state, over HTTPS only when served over HTTPS', () => {
    const response = markLobotSignInStarted(new NextResponse(null), new URL(LOBOT_AUTH));
    expect(response.headers.get('set-cookie')).toMatch(
      new RegExp(`^${LOBOT_SIGN_IN_STARTED_COOKIE}=.+; Secure`),
    );
  });

  it('leaves other clients, other paths and a missing state unmarked', () => {
    expect(cookieFor('https://lobehub.com/oidc/auth?client_id=lobehub-desktop&state=s')).toBe(
      undefined,
    );
    expect(cookieFor('https://lobehub.com/settings?client_id=lobot-desktop&state=s')).toBe(
      undefined,
    );
    expect(cookieFor('https://lobehub.com/oidc/auth?client_id=lobot-mobile')).toBe(undefined);
  });
});

describe('signedInDuringLobotAuthorization', () => {
  const cookie = cookieFor(LOBOT_AUTH);
  const later = new Date(STARTED_AT + 60_000);
  const desktop = { clientId: 'lobot-desktop' };

  afterEach(() => {
    vi.useRealTimers();
  });

  it('accepts a session created after this authorization sent the browser to sign in', () => {
    vi.useFakeTimers({ now: STARTED_AT + 2 * 60_000 });
    expect(
      signedInDuringLobotAuthorization({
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
      signedInDuringLobotAuthorization({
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
      signedInDuringLobotAuthorization({
        ...desktop,
        cookie,
        sessionCreatedAt: later,
        state: 's-1',
      }),
    ).toBe(false);
  });

  it('rejects the record of another Lobot app', () => {
    vi.useFakeTimers({ now: STARTED_AT + 2 * 60_000 });
    expect(
      signedInDuringLobotAuthorization({
        clientId: 'lobot-mobile',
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
      signedInDuringLobotAuthorization({
        ...desktop,
        cookie,
        sessionCreatedAt: before,
        state: 's-1',
      }),
    ).toBe(false);
    expect(
      signedInDuringLobotAuthorization({
        ...desktop,
        cookie,
        sessionCreatedAt: later,
        state: 's-2',
      }),
    ).toBe(false);
    expect(
      signedInDuringLobotAuthorization({
        ...desktop,
        cookie: undefined,
        sessionCreatedAt: later,
        state: 's-1',
      }),
    ).toBe(false);
    expect(
      signedInDuringLobotAuthorization({ cookie: '{bad', sessionCreatedAt: later, state: 's-1' }),
    ).toBe(false);
  });

  it('rejects a record the server did not sign, such as one written from another subdomain', () => {
    vi.useFakeTimers({ now: STARTED_AT + 2 * 60_000 });
    const [payload, signature] = cookie!.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ at: STARTED_AT, clientId: 'lobot-desktop', state: 's-2' }),
    ).toString('base64url');
    for (const forged of [
      JSON.stringify({ at: STARTED_AT, clientId: 'lobot-desktop', state: 's-1' }),
      `${forgedPayload}.${signature}`,
      `${payload}.${signature.slice(0, -2)}xx`,
      payload,
    ]) {
      expect(
        signedInDuringLobotAuthorization({
          ...desktop,
          cookie: forged,
          sessionCreatedAt: later,
          state: 's-1',
        }),
      ).toBe(false);
    }
    expect(
      signedInDuringLobotAuthorization({
        ...desktop,
        cookie: `${forgedPayload}.${signature}`,
        sessionCreatedAt: later,
        state: 's-2',
      }),
    ).toBe(false);
  });
});

describe('interactionPathFor', () => {
  it('routes both Lobot prompts through the Lobot sign-in route and others to the consent page', () => {
    expect(interactionPathFor('lobot-desktop', 'login', 'u1')).toBe('/oidc/lobot-sign-in/u1');
    expect(interactionPathFor('lobot-mobile', 'consent', 'u1')).toBe('/oidc/lobot-sign-in/u1');
    expect(interactionPathFor('lobehub-desktop', 'login', 'u1')).toBe('/oauth/consent/u1');
  });
});
