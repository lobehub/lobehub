// @vitest-environment node
import { createHash } from 'node:crypto';

import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { expect } from 'vitest';

import type { Browser, RequestOptions } from './browser';
import { codeOf, insertAccessToken, insertApp, redeem, refresh, signIn, tokensOf } from './flows';
import { describeParity, type Scenario } from './parity';
import { APP_URL } from './services';

const ask = (
  b: Browser,
  endpoint: string,
  form: Record<string, string>,
  options?: RequestOptions,
) =>
  b.send(`/oidc/token/${endpoint}`, {
    form: { client_id: 'lobehub-desktop', ...form },
    ...options,
  });

const newKey = async () => {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  return { jwk: await exportJWK(publicKey), privateKey };
};

const prove = async (
  { jwk, privateKey }: Awaited<ReturnType<typeof newKey>>,
  { path = '/oidc/token', ...claims }: Record<string, unknown> & { path?: string } = {},
) =>
  new SignJWT({ htm: 'POST', htu: `${APP_URL}${path}`, jti: crypto.randomUUID(), ...claims })
    .setProtectedHeader({ alg: 'ES256', jwk, typ: 'dpop+jwt' })
    .setIssuedAt((claims.iat as number) ?? undefined)
    .sign(privateKey);

const scenarios: Record<string, Scenario> = {
  'asking about tokens': async ({ browser, pool }) => {
    const b = browser('user_a');
    const tokens = tokensOf(await redeem(b, codeOf(await signIn(b, { prompt: 'consent' }))));
    const opaque = await insertAccessToken(pool);
    for (const token of [tokens.access_token, tokens.refresh_token, opaque, 'x', '']) {
      await ask(b, 'introspection', { token });
      await ask(b, 'introspection', { token, token_type_hint: 'refresh_token' });
      await ask(b, 'introspection', { token, token_type_hint: 'access_token' });
    }
    await ask(b, 'introspection', { client_id: 'lobehub-mobile', token: tokens.refresh_token });
    await ask(b, 'introspection', { client_id: 'nobody', token: tokens.refresh_token });
    await b.send('/oidc/token/introspection', {
      form: [
        ['client_id', 'lobehub-desktop'],
        ['token', 'a'],
        ['token', 'b'],
      ],
    });
    await insertAccessToken(pool, { extra: { a: 1 }, jkt: 'key', scope: '', sid: 's' });
    await ask(b, 'introspection', { token: opaque });
    await insertAccessToken(pool, { aud: 'https://api.test', kind: 'ClientCredentials' });
    await ask(b, 'introspection', { token: opaque });
    await refresh(b, tokens.refresh_token);
    await ask(b, 'introspection', { token: tokens.refresh_token });
    await pool.query('DELETE FROM oidc_grants');
    await ask(b, 'introspection', { token: tokens.refresh_token });
  },
  'ending tokens': async ({ browser, pool }) => {
    const b = browser('user_a');
    const login = async () =>
      tokensOf(await redeem(b, codeOf(await signIn(b, { prompt: 'consent' }))));
    let tokens = await login();
    await ask(b, 'revocation', { token: tokens.access_token });
    await ask(b, 'revocation', { token: 'x' });
    await ask(b, 'revocation', {});
    await ask(b, 'revocation', { client_id: 'lobehub-mobile', token: tokens.refresh_token });
    const opaque = await insertAccessToken(pool);
    await ask(b, 'revocation', { token: opaque });
    await refresh(b, tokens.refresh_token);
    tokens = await login();
    await ask(b, 'revocation', { token: tokens.refresh_token, token_type_hint: 'refresh_token' });
    await refresh(b, tokens.refresh_token);
    await signIn(b, { prompt: 'none' });
  },
  'reading the user': async ({ browser, pool }) => {
    const b = browser('user_a');
    const tokens = tokensOf(await redeem(b, codeOf(await signIn(b, { prompt: 'consent' }))));
    const opaque = await insertAccessToken(pool);
    const me = (authorization?: string, options: RequestOptions = {}) =>
      b.send('/oidc/me', { headers: authorization ? { authorization } : {}, ...options });
    await me(`Bearer ${opaque}`);
    await me(`bearer  ${opaque}`, { method: 'POST' });
    await me(undefined, { form: { access_token: opaque, scope: 'openid email' } });
    await me(`Bearer ${opaque}`, { form: { access_token: opaque } });
    await me();
    await me('Bearer');
    await me('Basic abc');
    await me(`DPoP ${opaque}`);
    await me(`Bearer ${opaque}`, { headers: { authorization: `Bearer ${opaque}`, dpop: 'x' } });
    await me(`Bearer ${tokens.access_token}`);
    await b.send('/oidc/me?scope=openid', { headers: { authorization: `Bearer ${opaque}` } });
    await b.send('/oidc/me?scope=phone', { headers: { authorization: `Bearer ${opaque}` } });
    await b.send(`/oidc/me?access_token=${opaque}`);
    await b.send('/oidc/me', {
      headers: { authorization: `Bearer ${opaque}`, origin: 'https://evil.test' },
    });
    await insertAccessToken(pool, { scope: 'profile' });
    await me(`Bearer ${opaque}`);
    await insertAccessToken(pool, { aud: 'x' });
    await me(`Bearer ${opaque}`);
    await insertAccessToken(pool, { jkt: 'x' });
    await me(`Bearer ${opaque}`);
    await insertAccessToken(pool, { accountId: 'user_b' });
    await me(`Bearer ${opaque}`);
    await insertAccessToken(pool);
    await pool.query(`UPDATE users SET banned = true WHERE id = 'user_a'`);
    await me(`Bearer ${opaque}`);
  },
  'token requests that are refused': async ({ browser }) => {
    const b = browser('user_a');
    const token = (form: Record<string, string>, options?: RequestOptions) =>
      b.send('/oidc/token', { form, ...options });
    await token({});
    await token({ client_id: 'lobehub-desktop' });
    await token({ client_id: 'lobehub-desktop', grant_type: 'password' });
    await token({ client_id: 'lobehub-desktop', grant_type: 'client_credentials' });
    await token({ client_id: 'lobehub-desktop', grant_type: 'authorization_code' });
    await token({ client_id: 'lobehub-desktop', grant_type: 'refresh_token' });
    await token({ client_id: 'nobody', grant_type: 'refresh_token' });
    await token({ client_id: 'lobehub-desktop', grant_type: 'refresh_token', refresh_token: 'x' });
    await b.send('/oidc/token', { json: { grant_type: 'refresh_token' } });
    const code = async () => codeOf(await signIn(b, { prompt: 'consent' }));
    await redeem(b, await code(), { code_verifier: 'x' });
    await redeem(b, await code(), { code_verifier: 'w'.repeat(50) });
    await redeem(b, await code(), { redirect_uri: 'https://evil.test/' });
    await redeem(b, await code(), { client_id: 'lobehub-mobile' });
    const { refresh_token } = tokensOf(await redeem(b, await code()));
    await refresh(b, refresh_token, { scope: 'openid world' });
    await refresh(b, refresh_token, { scope: 'openid' });
    await refresh(b, refresh_token, { resource: 'https://evil.test/' });
    await refresh(b, refresh_token, { client_id: 'lobehub-mobile' });
  },
  'a user who is gone': async ({ browser, pool }) => {
    const b = browser('user_a');
    const { refresh_token } = tokensOf(
      await redeem(b, codeOf(await signIn(b, { prompt: 'consent' }))),
    );
    await pool.query(`UPDATE users SET banned = true WHERE id = 'user_a'`);
    await refresh(b, refresh_token);
  },
  'apps with a secret': async ({ browser, pool, encrypt }) => {
    const b = browser('user_a');
    const client_secret = 'lcs_secret of/app+1';
    await insertApp(pool, {
      client_secret: await encrypt(client_secret),
      token_endpoint_auth_method: 'client_secret_post',
    });
    const app = {
      client_id: 'lca_app',
      prompt: 'consent',
      redirect_uri: 'https://app.test/callback',
    };
    const mine = { client_id: 'lca_app', redirect_uri: 'https://app.test/callback' };
    const code = async () => codeOf(await signIn(b, app));
    const basic = (id: string, secret: string) => ({
      authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}`,
    });
    const tokens = tokensOf(await redeem(b, await code(), { ...mine, client_secret }));
    await redeem(b, await code(), mine);
    await redeem(b, await code(), { ...mine, client_secret: 'wrong' });
    const withHeader = (headers: Record<string, string>) =>
      b.send('/oidc/token', {
        form: { grant_type: 'refresh_token', refresh_token: tokens.refresh_token },
        headers,
      });
    await withHeader(basic('lca_app', client_secret));
    await withHeader(basic('lca_app', 'wrong'));
    await withHeader(basic('nobody', 'x'));
    await withHeader({ authorization: 'Basic x' });
    await withHeader({ authorization: 'Bearer x' });
    await withHeader(basic('lca_app', ''));
    await ask(b, 'introspection', { ...mine, client_secret, token: tokens.refresh_token });
    const desktop = tokensOf(await redeem(b, codeOf(await signIn(b, { prompt: 'consent' }))));
    await ask(b, 'introspection', { ...mine, client_secret, token: desktop.refresh_token });
    await ask(b, 'revocation', { ...mine, client_secret, token: desktop.refresh_token });
    await pool.query('UPDATE oidc_clients SET enabled = false');
    await refresh(b, tokens.refresh_token, { client_id: 'lca_app', client_secret });
    await signIn(b, app);
  },
  'an app that acts for its owner': async ({ browser, pool, encrypt }) => {
    const b = browser();
    const client_secret = 'lcs_secret';
    await insertApp(pool, {
      client_secret: await encrypt(client_secret),
      grants: ['client_credentials'],
      redirect_uris: [],
      response_types: [],
      scopes: ['agent:read', 'chat:read'],
      token_endpoint_auth_method: 'client_secret_basic',
    });
    const token = (form: Record<string, string>) =>
      b.send('/oidc/token', {
        form: { client_id: 'lca_app', client_secret, grant_type: 'client_credentials', ...form },
      });
    await token({});
    await token({ scope: 'agent:read' });
    await token({ scope: 'agent:read model:read' });
    await token({ scope: 'agent:read openid' });
    await token({ resource: 'https://evil.test/', scope: 'agent:read' });
    // Nobody consents to what this token does, so its scopes limit it at the MCP endpoint, too.
    const { body } = await token({ resource: `${APP_URL}/mcp`, scope: 'agent:read' });
    expect(body).toMatchObject({ scope: 'agent:read' });
    await pool.query('UPDATE oidc_clients SET user_id = NULL');
    await token({ scope: 'agent:read' });
  },
  'proof of possession': async ({ browser, pool }) => {
    const b = browser('user_a');
    const key = await newKey();
    const other = await newKey();
    const send = async (form: Record<string, string>, dpop: string) =>
      b.send('/oidc/token', { form: { client_id: 'lobehub-desktop', ...form }, headers: { dpop } });
    const exchange = async (dpop: string) =>
      send(
        {
          code: codeOf(await signIn(b, { prompt: 'consent' })),
          code_verifier: 'v'.repeat(50),
          grant_type: 'authorization_code',
        },
        dpop,
      );
    const { refresh_token } = tokensOf(await exchange(await prove(key)));
    const again = async (dpop?: string) =>
      dpop ? send({ grant_type: 'refresh_token', refresh_token }, dpop) : refresh(b, refresh_token);
    await again(await prove(key));
    await again(await prove(other));
    await again();
    await again('x');
    const past = Math.floor(Date.now() / 1000) - 600;
    await again(await prove(key, { iat: past }));
    await again(await prove(key, { htm: 'GET' }));
    await again(await prove(key, { path: '/oidc/other' }));
    await again(await prove(key, { nonce: 'n' }));

    const opaque = await insertAccessToken(pool);
    const me = async (claims: Record<string, unknown>) =>
      b.send('/oidc/me', {
        headers: {
          authorization: `DPoP ${opaque}`,
          dpop: await prove(key, { htm: 'GET', path: '/oidc/me', ...claims }),
        },
      });
    await me({});
    await me({ ath: createHash('sha256').update(opaque).digest('base64url') });
  },
  'requests from pages': async ({ browser }) => {
    const b = browser();
    for (const path of ['/oidc/token', '/oidc/me', '/oidc/jwks', '/oidc/device/auth', '/oidc/auth'])
      await b.send(path, {
        headers: {
          'access-control-request-headers': 'authorization',
          'access-control-request-method': 'POST',
          'origin': 'https://page.test',
        },
        method: 'OPTIONS',
      });
    await b.send('/oidc/token', { method: 'OPTIONS' });
    const form = { client_id: 'lobehub-desktop', grant_type: 'refresh_token', refresh_token: 'x' };
    for (const origin of [APP_URL, 'https://evil.test', 'null'])
      await b.send('/oidc/token', { form, headers: { origin } });
    await b.send('/oidc/jwks', { headers: { origin: 'https://page.test' } });
    await b.send('/oidc/.well-known/openid-configuration', { headers: { origin: 'null' } });
    await b.send('/.well-known/oauth-authorization-server/oidc');
  },
};

describeParity('token', scenarios);
