// @vitest-environment node
import type { Pool } from 'pg';
import { expect } from 'vitest';

import type { Browser } from './browser';
import {
  answerPages,
  authorizeUrl,
  codeOf,
  goOn,
  insertApp,
  interactionOf,
  redeem,
  refresh,
  signIn,
  tokensOf,
} from './flows';
import { describeParity, type Scenario } from './parity';
import { APP_URL } from './services';

const REFUSED: Record<string, Record<string, string | undefined>> = {
  'a bad code challenge': { code_challenge: 'short' },
  'a bad code challenge method': { code_challenge_method: 'plain' },
  'a bad id token hint': { id_token_hint: 'not-a-token' },
  'a bad max age': { max_age: '-1' },
  'a bad prompt': { prompt: 'dance' },
  'a bad redirect address': { redirect_uri: 'https://evil.test/' },
  'a bad resource': { resource: 'not a resource' },
  'a bad response mode': { response_mode: 'pigeon' },
  'a bad response type': { response_type: 'token' },
  'a bad scope': { scope: 'openid world' },
  'an unknown client': { client_id: 'nobody' },
  'an unknown resource': { resource: 'https://evil.test/api' },
  'no client': { client_id: undefined },
  'no code challenge': { code_challenge: undefined, code_challenge_method: undefined },
  'no code challenge method': { code_challenge_method: undefined },
  'no redirect address': { redirect_uri: undefined },
  'no response type': { response_type: undefined },
  'none among other prompts': { prompt: 'none login' },
  'a request object': { request: 'x' },
  'a request address': { request_uri: 'https://evil.test/' },
};

/** A client without scopes of its own: its tokens open all of the API. */
const UNLIMITED = {
  client_id: 'lobehub-market',
  redirect_uri: 'http://localhost:8787/lobehub-oidc/consent/callback',
};

/** The user opens the page of an authorization that has ended meanwhile. */
const gone =
  (happen: (b: Browser, pool: Pool) => Promise<unknown>): Scenario =>
  async ({ browser, pool }) => {
    const b = browser('user_a');
    await signIn(b, { prompt: 'consent' });
    const uid = interactionOf(await b.send(authorizeUrl({ prompt: 'consent' })))!;
    expect(await b.send(`/oidc/interaction/${uid}`)).toMatchObject({ status: 200 });
    await happen(b, pool);
    expect(await b.send(`/oidc/interaction/${uid}`)).toMatchObject({
      body: { error: 'session_invalid' },
      status: 400,
    });
    const answered = await b.send('/oidc/consent', { form: { consent: 'accept', uid } });
    expect(answered).toMatchObject({ body: { error: 'invalid_request' }, status: 400 });
  };

const scenarios: Record<string, Scenario> = {
  'a first sign-in with its tokens': async ({ browser, pool }) => {
    const b = browser('user_a');
    const code = codeOf(await signIn(b, { prompt: 'consent' }));
    const tokens = tokensOf(await redeem(b, code));
    await redeem(b, code);
    const next = tokensOf(await refresh(b, tokens.refresh_token));
    await refresh(b, tokens.refresh_token);
    await pool.query(
      `UPDATE oidc_refresh_tokens SET consumed_at = consumed_at - interval '10 minutes'`,
    );
    await refresh(b, tokens.refresh_token);
    await refresh(b, next.refresh_token);
  },
  'later sign-ins in the same browser': async ({ browser }) => {
    const b = browser('user_a');
    await signIn(b);
    await signIn(b);
    await signIn(b, { prompt: 'none' });
    await signIn(b, { prompt: 'login' });
    await signIn(b, { prompt: 'consent' });
    await signIn(b, { prompt: 'login consent' });
    await signIn(b, { max_age: '0' });
    await signIn(b, { max_age: '3600' });
    await signIn(b, {
      client_id: 'lobehub-mobile',
      redirect_uri: 'com.lobehub.app://auth/callback',
    });
    await signIn(b, { scope: 'openid' });
    await signIn(b, { scope: 'openid profile', ui_locales: 'zh-CN en' });
  },
  'nobody signed in': async ({ browser }) => {
    const b = browser();
    await b.send(authorizeUrl());
    await b.send(authorizeUrl({ prompt: 'none' }));
    await browser('user_a').send(authorizeUrl({ prompt: 'none' }));
  },
  'a refusal by the user': async ({ browser }) => {
    const b = browser('user_a');
    await answerPages(b, await b.send(authorizeUrl()), 'deny');
    await signIn(b);
    await answerPages(b, await b.send(authorizeUrl({ prompt: 'consent' })), 'deny');
  },
  'another account in the same browser': async ({ browser }) => {
    const b = browser('user_a');
    codeOf(await signIn(b));
    b.userId = 'user_b';
    codeOf(await signIn(b));
    b.userId = 'user_a';
    await signIn(b, { prompt: 'login' });
  },
  'other ways to answer the client': async ({ browser }) => {
    const b = browser('user_a');
    await signIn(b, { response_mode: 'fragment' });
    await signIn(b, { response_mode: 'form_post' });
    await signIn(b, { response_mode: 'query', state: `a b&"'<ü>` });
    await signIn(b, { prompt: 'none', response_mode: 'form_post', scope: 'openid world' });
    await signIn(b, { nonce: 'n-1', response_type: 'code id_token' });
    await signIn(b, { response_type: 'none' });
  },
  'requests that are refused': async ({ browser }) => {
    const b = browser('user_a');
    for (const changes of Object.values(REFUSED)) await b.send(authorizeUrl(changes));
    await b.send(`${authorizeUrl()}&scope=openid`);
    await b.send(`${authorizeUrl()}&resource=${encodeURIComponent('urn:lobehub:chat')}`);
    await b.send('/oidc/auth', { form: [...new URL(authorizeUrl(), 'https://x').searchParams] });
    await b.send('/oidc/auth/unknown');
    await b.send('/oidc/unknown');
    await b.send('/oidc/token');
    await b.send('/oidc/token', { method: 'DELETE' });
    await b.send('/oidc/auth/a/b');
    await b.send('/oidc');
  },
  'two authorizations in one browser': async ({ browser, pool }) => {
    await insertApp(pool);
    const b = browser('user_a');
    const first = interactionOf(await b.send(authorizeUrl()))!;
    const app = { client_id: 'lca_app', redirect_uri: 'https://app.test/callback' };
    const second = interactionOf(await b.send(authorizeUrl(app)))!;

    // The page of the first one must not answer the second one, which the user has not seen there.
    expect(await b.send(`/oidc/interaction/${first}`)).toMatchObject({ status: 400 });
    const answered = await b.send('/oidc/consent', { form: { consent: 'accept', uid: first } });
    expect(answered).toMatchObject({ status: 400 });
    expect(await b.send(`/oidc/interaction/${second}`)).toMatchObject({
      body: { clientId: 'lca_app' },
      status: 200,
    });
  },
  // Its token opens the whole endpoint, although the client names no scope of it.
  'the MCP endpoint, silently': async ({ browser, pool }) => {
    await insertApp(pool, { scopes: ['openid', 'agent:read'] });
    const b = browser('user_a');
    const app = { client_id: 'lca_app', redirect_uri: 'https://app.test/callback' };
    const silent = { ...app, prompt: 'none', scope: 'openid' };
    const mcp = { ...silent, resource: `${APP_URL}/mcp` };
    codeOf(await signIn(b, { ...app, scope: 'openid agent:read' }));
    codeOf(await b.send(authorizeUrl(silent)));

    const refused = await b.send(authorizeUrl(mcp));
    expect(refused.headers.location).toContain('error=consent_required');
    const uid = interactionOf(await b.send(authorizeUrl({ ...mcp, prompt: undefined })))!;
    const { body } = await b.send(`/oidc/interaction/${uid}`);
    expect(body).toMatchObject({
      prompt: 'consent',
      scopes: expect.arrayContaining(['openid', 'mcp']),
    });

    codeOf(await signIn(b, { ...mcp, prompt: undefined }));
    codeOf(await b.send(authorizeUrl(mcp)));
    codeOf(await b.send(authorizeUrl(silent)));
  },
  'the API, silently, after the MCP endpoint': async ({ browser }) => {
    const api = { ...UNLIMITED, scope: 'openid email' };
    const mcp = { ...api, resource: `${APP_URL}/mcp` };

    const b = browser('user_a');
    codeOf(await signIn(b, mcp));
    for (const it of [api, { ...api, resource: `${APP_URL}/api/v1` }]) {
      const refused = await b.send(authorizeUrl({ ...it, prompt: 'none' }));
      expect(refused.headers.location).toContain('error=consent_required');
      const uid = interactionOf(await b.send(authorizeUrl(it)))!;
      const { body } = await b.send(`/oidc/interaction/${uid}`);
      expect(body).toMatchObject({ scopes: ['openid', 'email', 'api'] });
      codeOf(await signIn(b, it));
      codeOf(await b.send(authorizeUrl({ ...it, prompt: 'none' })));
    }
    codeOf(await b.send(authorizeUrl({ ...mcp, prompt: 'none' })));
  },
  // One scope of the endpoint must not pay for the API next to it, also not for an app with scopes.
  'the API, silently, together with the MCP endpoint': async ({ browser, pool }) => {
    await insertApp(pool);
    const app = { client_id: 'lca_app', redirect_uri: 'https://app.test/callback' };
    const mcp = { ...app, resource: `${APP_URL}/mcp`, scope: 'openid profile' };
    const both = `${authorizeUrl({ ...mcp, scope: 'mcp' })}&resource=urn:lobehub:chat`;

    const b = browser('user_a');
    codeOf(await signIn(b, mcp));
    const refused = await b.send(`${both}&prompt=none`);
    expect(refused.headers.location).toContain('error=consent_required');

    const asked = await b.send(both);
    const { body } = await b.send(`/oidc/interaction/${interactionOf(asked)}`);
    expect(body).toMatchObject({ scopes: expect.arrayContaining(['mcp', 'api']) });
    codeOf(await answerPages(b, asked));
    codeOf(await b.send(`${both}&prompt=none`));
  },
  'an app with scopes at the API after the MCP endpoint': async ({ browser, pool }) => {
    await insertApp(pool);
    const app = { client_id: 'lca_app', redirect_uri: 'https://app.test/callback' };
    const api = { ...app, scope: 'openid' };
    const mcp = { ...api, resource: `${APP_URL}/mcp` };

    const b = browser('user_a');
    codeOf(await signIn(b, mcp));
    const asked = await b.send(authorizeUrl(api));
    const { body } = await b.send(`/oidc/interaction/${interactionOf(asked)}`);
    expect(body).toMatchObject({ scopes: ['openid', 'api'] });
    codeOf(await answerPages(b, asked));
    for (const it of [api, mcp]) codeOf(await b.send(authorizeUrl({ ...it, prompt: 'none' })));

    // The other way round, the login to the API stays as it is.
    const other = browser('user_b');
    codeOf(await signIn(other, api));
    codeOf(await signIn(other, mcp));
    codeOf(await other.send(authorizeUrl({ ...api, prompt: 'none' })));
  },
  'the API by the name of all of it, after the MCP endpoint': async ({ browser, pool }) => {
    const b = browser('user_a');
    codeOf(await signIn(b, { ...UNLIMITED, resource: `${APP_URL}/mcp`, scope: 'openid' }));
    codeOf(await signIn(b, { ...UNLIMITED, scope: 'openid read' }));
    const { rows } = await pool.query(
      "SELECT data #>> '{resources,urn:lobehub:chat}' AS scope FROM oidc_grants",
    );
    expect(rows).toEqual([{ scope: 'read' }]);
  },
  // Nothing it asks for exists, so the user must not agree to all of the API for a refusal.
  'the API without a scope that exists, after the MCP endpoint': async ({ browser }) => {
    const b = browser('user_a');
    codeOf(await signIn(b, { ...UNLIMITED, resource: `${APP_URL}/mcp`, scope: 'openid' }));
    for (const scope of [undefined, 'offline_access', 'other']) {
      const refused = await b.send(authorizeUrl({ ...UNLIMITED, scope }));
      expect(refused.headers.location).toContain('error=access_denied');
    }
  },
  // The page must not name the endpoint for a token that does not work there.
  'a scope of the MCP endpoint at the API': async ({ browser }) => {
    const b = browser('user_a');
    const uid = interactionOf(
      await goOn(b, await b.send(authorizeUrl({ ...UNLIMITED, scope: 'openid mcp' }))),
    )!;
    const { body } = await b.send(`/oidc/interaction/${uid}`);
    expect(body).toMatchObject({ scopes: ['openid'] });
  },
  'the MCP endpoint without a scope that exists': async ({ browser }) => {
    const b = browser('user_a');
    for (const scope of [undefined, 'offline_access', 'other']) {
      const it = { ...UNLIMITED, resource: `${APP_URL}/mcp`, scope };
      codeOf(await signIn(b, { ...it, prompt: 'login' }));
      codeOf(await b.send(authorizeUrl({ ...it, prompt: 'none' })));
    }
  },
  // Its token is limited to the scopes of the API in it, and not at all without any.
  'the API, silently, after a part of it': async ({ browser }) => {
    const b = browser('user_a');
    codeOf(await signIn(b, { ...UNLIMITED, scope: 'openid agent:read' }));
    const all = { ...UNLIMITED, prompt: 'none', scope: 'openid' };
    const refused = await b.send(authorizeUrl(all));
    expect(refused.headers.location).toContain('error=consent_required');
    codeOf(await b.send(authorizeUrl({ ...all, scope: 'openid agent:read' })));
  },
  'the API, silently, after an earlier login to it': async ({ browser, pool }) => {
    const api = { ...UNLIMITED, scope: 'openid email' };
    const b = browser('user_a');
    codeOf(await signIn(b, api));
    // As the grants of all logins before: they name no resource.
    const { rows } = await pool.query("SELECT data -> 'resources' AS resources FROM oidc_grants");
    expect(rows).toEqual([{ resources: null }]);
    codeOf(await b.send(authorizeUrl({ ...api, prompt: 'none' })));

    // Both at once are one question.
    const both = `${authorizeUrl(api)}&resource=${encodeURIComponent(`${APP_URL}/mcp`)}`;
    const uid = interactionOf(await b.send(both))!;
    const answered = await b.send('/oidc/consent', { form: { consent: 'accept', uid } });
    codeOf(await goOn(b, answered));
    codeOf(await b.send(`${both}&prompt=none`));
  },
  'another account in the session': gone((_, pool) =>
    pool.query(
      `UPDATE oidc_sessions SET data = jsonb_set(data, '{accountId}', '"user_b"'), user_id = 'user_b'`,
    ),
  ),
  'an authorization without its cookie': gone(async (b) => b.cookies.delete('_interaction')),
  'an authorization without its session': gone((_, pool) =>
    pool.query('DELETE FROM oidc_sessions'),
  ),
  'an authorization that is too old': gone((_, pool) =>
    pool.query("UPDATE oidc_interactions SET expires_at = now() - interval '1 minute'"),
  ),
  'a page that was already answered': async ({ browser }) => {
    const b = browser('user_a');
    const uid = interactionOf(await b.send(authorizeUrl()))!;
    const answered = await b.send('/oidc/consent', { form: { consent: 'accept', uid } });
    await b.follow(answered);
    await b.follow(answered);
    await b.send('/oidc/consent', { form: { consent: 'accept', uid } });
    await browser('user_a').send('/oidc/consent', { form: { consent: 'accept', uid } });
  },
};

describeParity('authorize', scenarios);
