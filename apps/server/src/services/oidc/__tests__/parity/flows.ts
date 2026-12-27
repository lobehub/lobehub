import { createHash } from 'node:crypto';

import type { Pool } from 'pg';

import type { Browser, Exchange } from './browser';
import { APP_URL } from './services';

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
export const goOn = async (browser: Browser, first: Exchange) => {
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
) => {
  if (!refreshToken) throw new Error('there is only a refresh token after `prompt=consent`');
  return browser.send('/oidc/token', {
    form: {
      client_id: 'lobehub-desktop',
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      ...changes,
    },
  });
};

/** Puts an opaque access token into the database. Nothing issues them any more, but both know them. */
export const insertAccessToken = async (
  pool: Pool,
  { clientId = 'lobehub-desktop', ...changes }: Record<string, unknown> = {},
) => {
  const id = 'opaque-access-token-of-exactly-43-chars-aaa';
  const { rows } = await pool.query(
    'SELECT id, user_id FROM oidc_grants WHERE client_id = $1 LIMIT 1',
    [clientId],
  );
  const now = Math.floor(Date.now() / 1000);
  const data = {
    accountId: rows[0].user_id,
    clientId,
    exp: now + 3600,
    grantId: rows[0].id,
    gty: 'authorization_code',
    iat: now,
    jti: id,
    kind: 'AccessToken',
    scope: 'openid profile email',
    ...changes,
  };
  await pool.query(
    `INSERT INTO oidc_access_tokens (id, data, expires_at, user_id, client_id, grant_id)
      VALUES ($1, $2, now() + interval '1 hour', $3, $4, $5)
      ON CONFLICT (id) DO UPDATE SET data = excluded.data`,
    [id, data, rows[0].user_id, clientId, rows[0].id],
  );
  return id;
};

/** Starts what `lh login` does on a device without a browser. */
export const startDevice = async (browser: Browser, changes: Record<string, string> = {}) => {
  const { body } = await browser.send('/oidc/device/auth', {
    form: { client_id: 'lobehub-cli', scope: 'openid profile offline_access', ...changes },
  });
  return body as { device_code: string; user_code: string };
};

/** Types in the code and confirms it. Returns the first page with a question. */
export const confirmDevice = async (browser: Browser, user_code: string, signal?: AbortSignal) => {
  const secretOf = ({ headers }: Exchange) =>
    new URL(headers.location, APP_URL).searchParams.get('xsrf')!;
  const opened = await browser.send('/oidc/device');
  const shown = await browser.send('/oidc/device', { form: { user_code, xsrf: secretOf(opened) } });
  const form = { confirm: 'yes', user_code, xsrf: secretOf(shown) };
  return goOn(browser, await browser.send('/oidc/device', { form, signal }));
};

export const redeemDevice = (browser: Browser, device_code: string) =>
  browser.send('/oidc/token', {
    form: {
      client_id: 'lobehub-cli',
      device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    },
  });

/** Registers an app with a secret, as its owner would. */
export const insertApp = async (pool: Pool, changes: Record<string, unknown> = {}) => {
  const app: Record<string, unknown> = {
    application_type: 'web',
    client_secret: null,
    enabled: true,
    grants: ['authorization_code', 'refresh_token'],
    id: 'lca_app',
    name: 'App <1>',
    redirect_uris: ['https://app.test/callback'],
    response_types: ['code'],
    scopes: ['openid', 'profile', 'email', 'offline_access'],
    token_endpoint_auth_method: 'none',
    user_id: 'user_b',
    ...changes,
  };
  const columns = Object.keys(app);
  await pool.query(
    `INSERT INTO oidc_clients (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`)})`,
    Object.values(app),
  );
};

export interface Tokens {
  access_token: string;
  id_token: string;
  refresh_token: string;
}

export const tokensOf = ({ body, request, status }: Exchange) => {
  if (status !== 200) throw new Error(`${request}: ${status} ${JSON.stringify(body)}`);
  return body as Tokens;
};
