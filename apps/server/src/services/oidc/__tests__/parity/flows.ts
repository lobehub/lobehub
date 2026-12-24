import { createHash } from 'node:crypto';

import type { Browser, Exchange } from './browser';
import { APP_URL } from './parity';

export const VERIFIER = 'v'.repeat(50);
export const DESKTOP_REDIRECT = `${APP_URL}/oidc/callback/desktop`;

/** What the desktop app asks for. `undefined` leaves a parameter out. */
export const authorizeUrl = (changes: Record<string, string | undefined> = {}) => {
  const params: Record<string, string | undefined> = {
    client_id: 'lobehub-desktop',
    code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'),
    code_challenge_method: 'S256',
    redirect_uri: DESKTOP_REDIRECT,
    resource: 'urn:lobehub:chat',
    response_type: 'code',
    scope: 'profile email offline_access openid',
    state: 'st',
    ...changes,
  };
  const given = Object.entries(params).filter((it): it is [string, string] => it[1] !== undefined);
  return `/oidc/auth?${new URLSearchParams(given)}`;
};

export const interactionOf = ({ headers }: Exchange) =>
  /\/oauth\/consent\/([\w-]+)/.exec(headers.location ?? '')?.[1];

/** Does what a browser does by itself: follows redirects inside the provider, submits its forms. */
const goOn = async (browser: Browser, first: Exchange) => {
  let current = first;
  for (;;) {
    if (/\/oidc\/(?:auth|device|session)\b/.test(current.headers.location ?? ''))
      current = await browser.follow(current);
    else if (String(current.body).includes('/oidc/session/end/confirm'))
      current = await browser.submitForm(current);
    else return current;
  }
};

/** Answers the pages an authorization shows until it leaves for the client. */
export const answerPages = async (browser: Browser, first: Exchange, consent = 'accept') => {
  let current = first;
  for (let page = 0; page < 4; page++) {
    const uid = interactionOf(current);
    if (!uid) return current;
    await browser.send(`/oidc/interaction/${uid}`);
    current = await browser.send('/oidc/consent', { form: { consent, uid } });
    current = await goOn(browser, current);
  }
  return current;
};

export const signIn = async (
  browser: Browser,
  changes?: Record<string, string | undefined>,
): Promise<Exchange> =>
  answerPages(browser, await goOn(browser, await browser.send(authorizeUrl(changes))));

export const codeOf = ({ headers, request, status }: Exchange) => {
  const code = new URL(headers.location ?? '', APP_URL).searchParams.get('code');
  if (!code) throw new Error(`${request} gave no code: ${status} ${headers.location}`);
  return code;
};

export const redeem = (browser: Browser, code: string, changes: Record<string, string> = {}) =>
  browser.send('/oidc/token', {
    form: {
      client_id: 'lobehub-desktop',
      code,
      code_verifier: VERIFIER,
      grant_type: 'authorization_code',
      redirect_uri: DESKTOP_REDIRECT,
      ...changes,
    },
  });

export const refresh = (
  browser: Browser,
  refreshToken: string,
  changes: Record<string, string> = {},
) =>
  browser.send('/oidc/token', {
    form: {
      client_id: 'lobehub-desktop',
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      ...changes,
    },
  });

export interface Tokens {
  access_token: string;
  id_token: string;
  refresh_token: string;
}

export const tokensOf = ({ body, request, status }: Exchange) => {
  if (status !== 200) throw new Error(`${request}: ${status} ${JSON.stringify(body)}`);
  return body as Tokens;
};
