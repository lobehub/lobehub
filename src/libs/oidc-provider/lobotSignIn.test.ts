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

  afterEach(() => {
    vi.useRealTimers();
  });

  it('accepts a session created after this authorization sent the browser to sign in', () => {
    vi.useFakeTimers({ now: STARTED_AT + 2 * 60_000 });
    expect(
      signedInDuringLobotAuthorization({ cookie, sessionCreatedAt: later, state: 's-1' }),
    ).toBe(true);
  });

  it('stops accepting once the record is older than half an hour', () => {
    vi.useFakeTimers({ now: STARTED_AT + 31 * 60_000 });
    expect(
      signedInDuringLobotAuthorization({ cookie, sessionCreatedAt: later, state: 's-1' }),
    ).toBe(false);
  });

  it('rejects a session that already existed, another authorization, or no record', () => {
    vi.useFakeTimers({ now: STARTED_AT + 2 * 60_000 });
    const before = new Date(STARTED_AT - 1);
    expect(
      signedInDuringLobotAuthorization({ cookie, sessionCreatedAt: before, state: 's-1' }),
    ).toBe(false);
    expect(
      signedInDuringLobotAuthorization({ cookie, sessionCreatedAt: later, state: 's-2' }),
    ).toBe(false);
    expect(
      signedInDuringLobotAuthorization({
        cookie: undefined,
        sessionCreatedAt: later,
        state: 's-1',
      }),
    ).toBe(false);
    expect(
      signedInDuringLobotAuthorization({ cookie: '{bad', sessionCreatedAt: later, state: 's-1' }),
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
