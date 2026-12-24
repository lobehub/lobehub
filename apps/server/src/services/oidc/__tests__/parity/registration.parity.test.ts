// @vitest-environment node
import type { Pool } from 'pg';

import type { Browser } from './browser';
import { codeOf, insertApp, redeem, refresh, signIn, tokensOf } from './flows';
import { describeParity, type Scenario } from './parity';

const DEVICE_CODE = 'urn:ietf:params:oauth:grant-type:device_code';

let count = 0;
/** Creates a token that lets an app register itself, as the settings page does. */
const allow = async (pool: Pool, workspaceId: string | null = null, changes: object = {}) => {
  const id = `registration-token-of-exactly-43-chars-${String(++count).padStart(4, '0')}`;
  const now = Math.floor(Date.now() / 1000);
  const data = {
    exp: now + 3600,
    iat: now,
    jti: id,
    kind: 'InitialAccessToken',
    lobehubWorkspaceId: workspaceId,
    policies: ['lobehub-owner'],
    ...changes,
  };
  await pool.query(
    `INSERT INTO oidc_access_tokens (id, data, expires_at, user_id, client_id)
      VALUES ($1, $2, to_timestamp($3), 'user_b', 'urn:lobehub:registration')`,
    [id, data, data.exp],
  );
  return id;
};

const register = (b: Browser, token: string | undefined, json: unknown) =>
  b.send('/oidc/reg', { headers: token ? { authorization: `Bearer ${token}` } : {}, json });

const APP = { client_name: 'App', redirect_uris: ['https://app.test/callback'] };

/** Registers one app after the other, each with a token of its own. */
const registering =
  (...apps: unknown[]): Scenario =>
  async ({ browser, pool }) => {
    const b = browser();
    for (const app of apps) await register(b, await allow(pool), app);
    await pool.query('UPDATE oidc_access_tokens SET data = data');
  };

const without = (field: keyof typeof APP) => {
  const { [field]: _, ...rest } = APP;
  return rest;
};

const scenarios: Record<string, Scenario> = {
  'an app registers and is used': async ({ browser, pool }) => {
    const cli = browser();
    const token = await allow(pool);
    const app = {
      ...APP,
      client_uri: 'https://app.test',
      grant_types: ['authorization_code', 'refresh_token'],
      logo_uri: 'https://app.test/logo.png',
      token_endpoint_auth_method: 'client_secret_post',
    };
    const { client_id, client_secret } = (await register(cli, token, app)).body as any;
    await register(cli, token, app);

    const b = browser('user_a');
    const redirect_uri = APP.redirect_uris[0];
    const code = codeOf(await signIn(b, { client_id, prompt: 'consent', redirect_uri }));
    const tokens = tokensOf(await redeem(b, code, { client_id, client_secret, redirect_uri }));
    await refresh(b, tokens.refresh_token, { client_id, client_secret });
  },
  'what an app may say': registering(
    APP,
    { ...APP, token_endpoint_auth_method: 'none' },
    { ...APP, application_type: 'native', redirect_uris: ['http://127.0.0.1/callback'] },
    { ...APP, application_type: 'native', redirect_uris: ['http://[::1]:80/callback'] },
    { ...APP, client_id: 'mine', client_secret: 'mine', client_secret_expires_at: 5 },
    { ...APP, lobehub_owner_user_id: 'user_a', lobehub_pending_approval: false, unknown: 1 },
    { ...APP, client_name: ' App ', scope: 'openid agent:read openid' },
    {
      ...APP,
      contacts: ['a@example.com'],
      default_max_age: 10,
      dpop_bound_access_tokens: true,
      initiate_login_uri: 'https://app.test/login',
      policy_uri: 'https://app.test/policy',
      post_logout_redirect_uris: ['https://app.test/bye', 'https://app.test/bye'],
      require_auth_time: true,
      response_modes: ['query'],
      tos_uri: 'https://app.test/tos',
    },
    { client_name: 'CLI', grant_types: [DEVICE_CODE], response_types: [] },
    { ...APP, grant_types: [DEVICE_CODE] },
    { ...APP, grant_types: [] },
    {
      client_name: 'Robot',
      grant_types: ['client_credentials'],
      response_types: [],
      scope: 'agent:read',
      token_endpoint_auth_method: 'client_secret_basic',
    },
  ),
  'what LobeHub refuses': registering(
    {},
    { ...APP, client_name: ' ' },
    { ...APP, client_name: 1 },
    { ...APP, client_name: '\u{1F600}'.repeat(33) },
    { ...APP, jwks_uri: 'https://app.test/keys' },
    { ...APP, backchannel_logout_uri: 'https://app.test/bye' },
    { ...APP, jwks: { keys: [] } },
    { ...APP, client_uri: 'http://app.test' },
    { ...APP, logo_uri: 'x' },
    { ...APP, redirect_uris: ['https://*.app.test/'] },
    { ...APP, redirect_uris: ['http://app.test/'] },
    { ...APP, redirect_uris: ['https://app.test/#x'] },
    { ...APP, redirect_uris: ['https://me:pw@app.test/'] },
    { ...APP, redirect_uris: ['app'] },
    { ...APP, redirect_uris: ['app://callback'] },
    { ...APP, redirect_uris: Array.from({ length: 21 }, (_, i) => `https://app.test/${i}`) },
    { ...APP, post_logout_redirect_uris: ['http://app.test/'] },
    { ...APP, token_endpoint_auth_method: 'private_key_jwt' },
    { ...APP, grant_types: ['implicit'] },
    { ...APP, grant_types: ['password'] },
    { ...APP, grant_types: ['client_credentials'], scope: 'openid' },
    { ...APP, grant_types: ['client_credentials'], token_endpoint_auth_method: 'none' },
    { ...APP, scope: 'openid world' },
  ),
  'what the protocol refuses': registering(
    without('redirect_uris'),
    { ...APP, redirect_uris: [] },
    { ...APP, response_types: ['token'] },
    { ...APP, response_types: 'code' },
    { ...APP, response_types: ['id_token code'] },
    { ...APP, response_types: ['id_token'] },
    { ...APP, response_modes: ['x'] },
    { ...APP, response_modes: [] },
    { ...APP, application_type: 'desktop' },
    { ...APP, application_type: 1 },
    { ...APP, application_type: 'native', redirect_uris: ['https://localhost/'] },
    { ...APP, contacts: 'a@example.com' },
    { ...APP, contacts: ['a'] },
    { ...APP, contacts: [1] },
    { ...APP, default_acr_values: ['a'] },
    { ...APP, default_max_age: -1 },
    { ...APP, default_max_age: 'x' },
    { ...APP, dpop_bound_access_tokens: 'yes' },
    { ...APP, id_token_signed_response_alg: 'HS256' },
    { ...APP, initiate_login_uri: 'http://app.test/' },
    { ...APP, scope: 1 },
    { ...APP, scope: '' },
    { ...APP, scope: 'openid  profile' },
    { ...APP, subject_type: 'pairwise' },
    { ...APP, token_endpoint_auth_signing_alg: 'RS256' },
  ),
  'requests that are refused': async ({ browser, pool }) => {
    const b = browser('user_a');
    await register(b, undefined, APP);
    await register(b, 'x', APP);
    await register(b, await allow(pool, null, { exp: 1 }), APP);
    await register(b, await allow(pool, null, { kind: 'AccessToken' }), APP);
    const token = await allow(pool);
    const authorization = `Bearer ${token}`;
    await b.send('/oidc/reg', { headers: { authorization }, method: 'POST' });
    await b.send('/oidc/reg', { form: APP as any, headers: { authorization } });
    await b.send('/oidc/reg', { headers: { authorization }, json: [APP] });
    await b.send('/oidc/reg', { headers: { authorization }, json: null });
    await b.send('/oidc/reg', {
      headers: { authorization, 'content-type': 'application/json' },
      raw: '{',
    });
    await b.send('/oidc/reg', { headers: { authorization: `Basic ${token}` }, json: APP });
    await b.send('/oidc/reg', { headers: { authorization: 'Bearer' }, json: APP });
    await b.send('/oidc/reg', { headers: { authorization } });
    await b.send('/oidc/reg/lcd_x');
    await b.send('/oidc/reg/lcd_x', { headers: { authorization } });
    await b.send('/oidc/reg/lcd_x', { headers: { authorization }, method: 'DELETE' });
  },
  'apps that the settings no longer allow': async ({ browser, pool }) => {
    const b = browser('user_a');
    for (const changes of [
      { scopes: ['openid', 'gone:read'] },
      { grants: ['gone'] },
      { redirect_uris: [] },
      { client_secret: 'not encrypted', token_endpoint_auth_method: 'client_secret_post' },
      { client_secret: null, token_endpoint_auth_method: 'client_secret_post' },
    ]) {
      await insertApp(pool, changes);
      await signIn(b, { client_id: 'lca_app', redirect_uri: 'https://app.test/callback' }).catch(
        () => {},
      );
      await refresh(b, 'x', { client_id: 'lca_app' });
      await pool.query('DELETE FROM oidc_clients');
    }
  },
  'how LobeHub describes itself to services it connects to': async ({ browser }) => {
    const path = '/oauth/connector/client-metadata.json';
    await browser().send(path);
    await browser('user_a').send(path);
    await browser().send(path, { method: 'HEAD' });
  },
};

describeParity('registration', scenarios);
describeParity(
  'registration with approval',
  { 'an app registers': registering(APP) },
  {
    env: { OIDC_DYNAMIC_REGISTRATION_REQUIRE_APPROVAL: '1' },
  },
);
