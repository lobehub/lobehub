// @vitest-environment node
import { createHash } from 'node:crypto';

import { decodeJwt } from 'jose';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Browser } from './browser';
import { codeOf, insertApp, interactionOf, tokensOf, VERIFIER } from './flows';
import { type MainService, startMainService } from './mainService';
import { APP_URL, DIRECT_URL, type Services, startServices } from './services';

const serverUrl = process.env.OIDC_PARITY_DATABASE_URL;
const API_URL = `${APP_URL}/api/v1`;
const REDIRECT = 'https://app.test/callback';

interface Discovery {
  authorization_endpoint: string;
  issuer: string;
  token_endpoint: string;
}

/** A program that only knows the address of the API finds out by itself where to sign in. */
describe.skipIf(!serverUrl).each([
  { issuer: DIRECT_URL, issuedBy: 'Go' },
  { issuer: `${APP_URL}/oidc`, issuedBy: 'Node' },
])('signing in to /api/v1 with $issuedBy', ({ issuedBy, issuer }) => {
  let running: Services;
  let main: MainService;
  let api: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
  let pool: Pool;

  beforeAll(async () => {
    running = await startServices(serverUrl!, `api_${issuedBy.toLowerCase()}`);
    main =
      issuedBy === 'Go' ? running.main : await startMainService(running.database.db, running.env);
    pool = running.database.pool;
    // Loaded now, with the settings of this service.
    api = (await import('@lobechat/openapi')).default;
  }, 180_000);

  afterAll(async () => {
    if (main !== running?.main) await main?.close();
    await running?.stop();
  }, 180_000);

  /** Someone who is signed in to the web app. Each domain has cookies of its own. */
  const openBrowser = () => {
    const web = new Browser(() => main.origin, 'user_a', []);
    const direct = new Browser(() => running.go.publicOrigin, undefined, []);
    return (url: string) => (new URL(url, APP_URL).origin === DIRECT_URL ? direct : web);
  };

  it('works with what the API says about itself, and the token opens nothing else', async () => {
    await running.database.reset();
    await insertApp(pool);
    const at = openBrowser();

    const refused = await api.request('/api/v1/users/me');
    expect(refused.status).toBe(401);
    const link = /resource_metadata="([^"]+)"/.exec(refused.headers.get('www-authenticate')!)![1];
    const described = await at(link).send(link);
    expect(described.headers['access-control-allow-origin']).toBe('*');
    expect(described.headers['cache-control']).toBe('public, max-age=3600');
    // Both implementations say the same, apart from the issuer.
    expect(described.body).toEqual({
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      resource: API_URL,
      resource_documentation: 'https://lobehub.com/docs/development/api/authentication',
      resource_name: 'LobeHub API',
      scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
    });
    const { authorization_servers, resource, scopes_supported } = described.body as {
      authorization_servers: string[];
      resource: string;
      scopes_supported: string[];
    };

    // RFC 8414 puts the path of an issuer behind the well-known one.
    const { origin, pathname } = new URL(authorization_servers[0]);
    const metadataUrl = `${origin}/.well-known/oauth-authorization-server${pathname.replace(/\/$/, '')}`;
    const metadata = (await at(metadataUrl).send(metadataUrl)).body as Discovery;
    expect(metadata.issuer).toBe(authorization_servers[0]);

    const client = { client_id: 'lca_app', redirect_uri: REDIRECT };
    const authorize = `${metadata.authorization_endpoint}?${new URLSearchParams({
      ...client,
      code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'consent',
      resource,
      response_type: 'code',
      scope: scopes_supported.join(' '),
      state: 'st',
    })}`;
    let page = await at(authorize).send(authorize);
    while (!page.headers.location?.startsWith(REDIRECT)) {
      const uid = interactionOf(page);
      page = uid
        ? await at(APP_URL).send('/oidc/consent', { form: { consent: 'accept', uid } })
        : await at(page.headers.location).follow(page);
    }

    const redeem = async (form: Record<string, string>) =>
      tokensOf(
        await at(metadata.token_endpoint).send(metadata.token_endpoint, {
          form: { ...client, ...form },
        }),
      );
    const first = await redeem({
      code: codeOf(page),
      code_verifier: VERIFIER,
      grant_type: 'authorization_code',
    });
    const renewed = await redeem({
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
    });

    const { validateOIDCJWT } = main.loginTokens;
    for (const { access_token } of [first, renewed]) {
      expect(decodeJwt(access_token)).toMatchObject({
        aud: API_URL,
        iss: issuer,
        scope: scopes_supported.join(' '),
      });
      const answer = await api.request('/api/v1/users/me', {
        headers: { authorization: `Bearer ${access_token}` },
      });
      expect(answer.status, await answer.clone().text()).toBe(200);
      // tRPC names no path, and other endpoints name their own.
      for (const path of [undefined, '/mcp', '/api/v10'])
        await expect(validateOIDCJWT(access_token, { pathname: path })).rejects.toThrow(
          'issued for another resource',
        );
    }
  }, 60_000);
});
