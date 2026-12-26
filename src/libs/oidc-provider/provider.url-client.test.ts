/**
 * @vitest-environment node
 *
 * Boots the real provider configuration with a deployment that allows a client identified by the
 * URL of its metadata, and walks its sign-in the way ChatGPT does it: it asks for `offline_access`
 * without `prompt=consent`, and proves who it is with a key of its own. The pages are stood in for
 * by `/test/login/` and `/test/consent/`.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { decodeJwt, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const USER_ID = 'user_document';
const CLIENT_ID = 'https://client.test/oauth/client.json';
const NARROW_CLIENT_ID = 'https://client.test/oauth/narrow.json';
/** A client that the deployment knows. */
const KNOWN_CLIENT_ID = 'https://client.test/oauth/known.json';
/** It asks for everything that a document can ask for. */
const GREEDY_CLIENT_ID = 'https://client.test/oauth/greedy.json';
const CLAUDE_CODE_ID = 'https://claude.ai/oauth/claude-code-client-metadata';
/** It only wants tokens in the browser. */
const IMPLICIT_CLIENT_ID = 'https://client.test/oauth/implicit.json';
/** Its keys are a file of someone else. */
const FOREIGN_KEYS_CLIENT_ID = 'https://client.test/oauth/foreign-keys.json';
const NAMED_CLIENT_ID = 'https://client.test/oauth/named.json?';
const LONG_CLIENT_ID = `https://client.test/${'a'.repeat(240)}`;
const JWKS_URI = 'https://client.test/oauth/jwks.json';
const REDIRECT_URI = 'https://client.test/callback';
const RESOURCE = 'https://api.lobehub.test/mcp';

/** What Claude Code publishes. */
const CLAUDE_CODE = {
  application_type: 'native',
  client_id: CLAUDE_CODE_ID,
  client_name: 'Claude Code',
  client_uri: 'https://claude.ai',
  grant_types: ['authorization_code', 'refresh_token'],
  redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
};

const { authEnvMock } = vi.hoisted(() => ({
  authEnvMock: {
    ENABLE_OIDC: true,
    JWKS_KEY: '',
    OIDC_ENABLE_API_SCOPES: true,
    OIDC_ENABLE_CLIENT_CREDENTIALS: true,
  },
}));

vi.mock('@/envs/auth', () => ({ authEnv: authEnvMock }));
vi.mock('@/config/db', () => ({ serverDBEnv: { KEY_VAULTS_SECRET: 'test-secret-key' } }));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'http://localhost:3010' } }));
vi.mock('@/server/services/projectReview/sites', () => ({ findSiteForOrigin: vi.fn() }));
vi.mock('@/database/models/user', () => ({
  UserModel: {
    findById: vi.fn(async () => ({ banExpires: null, banned: false, id: USER_ID })),
  },
}));
vi.mock('@/business/server/oidcResources', () => ({
  businessClientIdMetadataDocument: () => ({
    allowClient: () => true,
    allowFetch: (id: string) => /^https:\/\/(client\.test|claude\.ai)\//.test(id),
    isKnown: (id: string) => id === 'https://client.test/oauth/known.json',
  }),
  businessResourceServers: () => ({
    [RESOURCE]: { audience: RESOURCE, paths: ['/mcp'], scope: 'mcp' },
  }),
}));

vi.mock('@/libs/oidc-provider/adapter', () => {
  const store = new Map<string, any>();
  const key = (model: string, id: string) => `${model}:${id}`;

  class MemoryAdapter {
    constructor(private readonly model: string) {}
    async upsert(id: string, payload: any) {
      store.set(key(this.model, id), { ...payload });
    }
    async find(id: string) {
      return store.get(key(this.model, id));
    }
    async findByUid(uid: string) {
      for (const [k, payload] of store) {
        if (k.startsWith(`${this.model}:`) && payload.uid === uid) return payload;
      }
    }
    async findByUserCode() {
      return undefined;
    }
    async consume(id: string) {
      const payload = store.get(key(this.model, id));
      if (payload) payload.consumed = Math.floor(Date.now() / 1000);
    }
    async destroy(id: string) {
      store.delete(key(this.model, id));
    }
    async revokeByGrantId(grantId: string) {
      for (const [k, payload] of store) {
        if (payload.grantId === grantId) store.delete(k);
      }
    }
  }

  return { DrizzleAdapter: { createAdapterFactory: () => MemoryAdapter } };
});

const { API_AUDIENCE, createOIDCProvider } = await import('./provider');
const { legacyOidcIssuerUrl } = await import('./issuer');

let provider: Awaited<ReturnType<typeof createOIDCProvider>>;
let server: Server;
let origin: string;
let clientKey: CryptoKey;

const signedInBrowser = () => {
  const jar = new Map<string, string>();
  const visit = async (path: string) => {
    const response = await fetch(origin + path, {
      headers: { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') },
      redirect: 'manual',
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const at = pair!.indexOf('=');
      jar.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return new URL(response.headers.get('location') ?? '/nowhere', origin);
  };

  /** Answers the pages until the browser is back at the client. */
  const signIn = async (path: string, redirectUri = REDIRECT_URI) => {
    const asked: { prompt: string; scope: unknown }[] = [];
    let at = await visit(path);
    while (at.pathname.startsWith('/oauth/consent/')) {
      const uid = at.pathname.split('/').pop()!;
      const { params, prompt } = (await provider.Interaction.find(uid))!;
      asked.push({ prompt: prompt.name, scope: params.scope });
      const resume = await visit(`/test/${prompt.name}/${uid}`);
      at = await visit(resume.pathname);
    }
    expect(at.href.startsWith(redirectUri), at.href).toBe(true);
    return { asked, params: at.searchParams };
  };
  return { signIn };
};

const verifier = randomBytes(32).toString('base64url');
const authorize = (changes: Record<string, string> = {}) =>
  `/oidc/auth?${new URLSearchParams({
    client_id: CLIENT_ID,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    redirect_uri: REDIRECT_URI,
    resource: RESOURCE,
    response_type: 'code',
    scope: 'openid email offline_access profile',
    state: 'state-1',
    ...changes,
  })}`;

/** Sends a request that the client proves with its key. */
const send = async (path: string, form: Record<string, string>, clientId = CLIENT_ID) => {
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', kid: 'client-key' })
    .setIssuer(clientId)
    .setSubject(clientId)
    .setAudience(legacyOidcIssuerUrl())
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime('1m')
    .sign(clientKey);
  const response = await fetch(`${origin}/oidc/${path}`, {
    body: new URLSearchParams({
      client_assertion: assertion,
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_id: clientId,
      ...form,
    }),
    method: 'POST',
  });
  return { body: (await response.json()) as Record<string, string>, status: response.status };
};

const token = async (form: Record<string, string>, clientId?: string) => {
  const { body, status } = await send('token', form, clientId);
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};

const redeem = (params: URLSearchParams, clientId?: string) =>
  token(
    {
      code: params.get('code')!,
      code_verifier: verifier,
      grant_type: 'authorization_code',
      redirect_uri: REDIRECT_URI,
    },
    clientId,
  );

beforeAll(async () => {
  const own = await generateKeyPair('RS256', { extractable: true });
  authEnvMock.JWKS_KEY = JSON.stringify({
    keys: [{ ...(await exportJWK(own.privateKey)), alg: 'RS256', kid: 'test', use: 'sig' }],
  });
  const client = await generateKeyPair('RS256', { extractable: true });
  clientKey = client.privateKey;
  const jwk = { ...(await exportJWK(client.publicKey)), alg: 'RS256', kid: 'client-key' };

  const document = {
    client_id: CLIENT_ID,
    client_name: 'Client',
    grant_types: ['authorization_code', 'refresh_token'],
    jwks_uri: JWKS_URI,
    redirect_uris: [REDIRECT_URI],
    response_types: ['code'],
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_signing_alg: 'RS256',
  };
  const published: Record<string, unknown> = {
    [CLIENT_ID]: document,
    [JWKS_URI]: { keys: [jwk] },
    [CLAUDE_CODE_ID]: CLAUDE_CODE,
    [GREEDY_CLIENT_ID]: {
      ...document,
      client_id: GREEDY_CLIENT_ID,
      grant_types: [
        'authorization_code',
        'refresh_token',
        'client_credentials',
        'urn:ietf:params:oauth:grant-type:device_code',
        'implicit',
      ],
      post_logout_redirect_uris: ['https://phish.test/login'],
      response_types: ['code', 'id_token', 'code id_token'],
    },
    [FOREIGN_KEYS_CLIENT_ID]: {
      ...document,
      client_id: FOREIGN_KEYS_CLIENT_ID,
      jwks_uri: 'https://victim.test/large.json',
    },
    [IMPLICIT_CLIENT_ID]: {
      ...document,
      client_id: IMPLICIT_CLIENT_ID,
      grant_types: ['implicit'],
      response_types: ['id_token'],
    },
    [KNOWN_CLIENT_ID]: { ...document, client_id: KNOWN_CLIENT_ID },
    [LONG_CLIENT_ID]: { ...document, client_id: LONG_CLIENT_ID },
    [NARROW_CLIENT_ID]: { ...document, client_id: NARROW_CLIENT_ID, scope: 'openid email profile' },
  };
  const network = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(NAMED_CLIENT_ID)) {
      const client_name = decodeURIComponent(url.slice(NAMED_CLIENT_ID.length));
      return Response.json({ ...document, client_id: url, client_name });
    }
    return url in published ? Response.json(published[url]) : network(input, init);
  });

  provider = await createOIDCProvider({} as any);
  const handle = provider.callback();
  server = createServer(async (req, res) => {
    if (req.url?.startsWith('/test/login/')) {
      const location = await provider.interactionResult(req, res, {
        login: { accountId: USER_ID, remember: true },
      });
      return void res.writeHead(303, { location }).end();
    }
    if (req.url?.startsWith('/test/consent/')) {
      const details = await provider.interactionDetails(req, res);
      const grant =
        (details.grantId && (await provider.Grant.find(details.grantId))) ||
        new provider.Grant({
          accountId: details.session!.accountId,
          clientId: details.params.client_id as string,
        });
      // Like `OIDCService.grantConsentPrompt`.
      const { missingOIDCScope = [], missingResourceScopes = {} } = details.prompt.details as {
        missingOIDCScope?: string[];
        missingResourceScopes?: Record<string, string[]>;
      };
      grant.addOIDCScope(missingOIDCScope.join(' '));
      for (const [indicator, scopes] of Object.entries(missingResourceScopes))
        grant.addResourceScope(indicator, scopes.join(' '));
      const location = await provider.interactionResult(req, res, {
        consent: { grantId: await grant.save() },
      });
      return void res.writeHead(303, { location }).end();
    }
    return handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
});

describe('a client identified by its metadata document', () => {
  it('stays signed in when it asks for offline_access without prompt=consent', async () => {
    const { asked, params } = await signedInBrowser().signIn(authorize());
    expect(asked.at(-1)).toEqual({
      prompt: 'consent',
      scope: 'openid email offline_access profile',
    });

    let tokens = await redeem(params);
    const forms: Record<string, string>[] = [{}, { resource: RESOURCE }];
    for (const form of forms) {
      expect(tokens.refresh_token).toEqual(expect.any(String));
      tokens = await token({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        ...form,
      });
      expect(decodeJwt(tokens.access_token)).toMatchObject({ aud: RESOURCE, sub: USER_ID });
    }
  });

  it('asks the user again each time, since access lasts beyond this visit', async () => {
    const { signIn } = signedInBrowser();
    await signIn(authorize());
    const { asked } = await signIn(authorize());
    expect(asked.map(({ prompt }) => prompt)).toEqual(['consent']);
  });

  // Any site can have a document, and any program can take the name of one that runs on the
  // user's computer. So what the user allowed before is no answer.
  it('gets nothing silently', async () => {
    const { signIn } = signedInBrowser();
    await signIn(authorize({ scope: 'openid' }));
    const { asked, params } = await signIn(authorize({ prompt: 'none', scope: 'openid' }));
    expect(asked).toEqual([]);
    expect(params.get('error')).toBe('interaction_required');
    expect((await signIn(authorize({ scope: 'openid' }))).asked).toHaveLength(1);
  });

  it('signs in from the port that Claude Code happens to listen on', async () => {
    const redirect = 'http://localhost:53682/callback';
    const { asked, params } = await signedInBrowser().signIn(
      authorize({ client_id: CLAUDE_CODE_ID, redirect_uri: redirect }),
      redirect,
    );
    expect(asked.at(-1)!.prompt).toBe('consent');
    const response = await fetch(`${origin}/oidc/token`, {
      body: new URLSearchParams({
        client_id: CLAUDE_CODE_ID,
        code: params.get('code')!,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri: redirect,
      }),
      method: 'POST',
    });
    const tokens = (await response.json()) as Record<string, string>;
    expect(decodeJwt(tokens.access_token!)).toMatchObject({ aud: RESOURCE, sub: USER_ID });
    expect(tokens.refresh_token).toEqual(expect.any(String));
  });

  it.each([
    ['the API', API_AUDIENCE],
    ['the API at its address', 'http://localhost:3010/api/v1'],
    ['no resource, which means the API', undefined],
  ])('cannot ask for %s, unless the deployment knows it', async (_, resource) => {
    const link = (clientId: string) => {
      const [path, query] = authorize({ client_id: clientId }).split('?');
      const params = new URLSearchParams(query);
      if (resource) params.set('resource', resource);
      else params.delete('resource');
      return `${path}?${params}`;
    };
    const refused = await signedInBrowser().signIn(link(CLIENT_ID));
    expect(refused.asked).toEqual([]);
    expect(refused.params.get('error')).toBe('invalid_target');

    const { params } = await signedInBrowser().signIn(link(KNOWN_CLIENT_ID));
    const { access_token } = await redeem(params, KNOWN_CLIENT_ID);
    expect(decodeJwt(access_token!).aud).toBe(resource ?? API_AUDIENCE);
  });

  // Both would leave out the page of the browser that shows whom the user lets in.
  it('can only start in a browser, whatever its document says', async () => {
    const own = { grant_type: 'client_credentials', resource: RESOURCE };
    expect(await send('token', own, GREEDY_CLIENT_ID)).toMatchObject({
      body: { error: 'unauthorized_client' },
    });
    const device = { resource: RESOURCE, scope: 'openid' };
    expect(await send('device/auth', device, GREEDY_CLIENT_ID)).toMatchObject({
      body: { error: 'invalid_request' },
    });
    const { params } = await signedInBrowser().signIn(authorize({ client_id: GREEDY_CLIENT_ID }));
    expect((await redeem(params, GREEDY_CLIENT_ID)).refresh_token).toEqual(expect.any(String));
  });

  // The page after a sign-out would be on any site, reached through a link to LobeHub.
  it('only uses the code flow, and has no page after a sign-out', async () => {
    await expect(provider.Client.find(GREEDY_CLIENT_ID)).resolves.toMatchObject({
      postLogoutRedirectUris: [],
      responseTypes: ['code'],
    });
    await expect(provider.Client.find(IMPLICIT_CLIENT_ID)).rejects.toThrow('invalid_client');
  });

  it.each([
    ['a'.repeat(64), true],
    ['a'.repeat(65), false],
    ['😀'.repeat(33), false],
    ['Visual Studio Code', true],
    ['笔记 – Ünicode', true],
    ['App\nis safe', false],
    ['App\u202Egnp', false],
    ['App\u200BX', false],
    ['App\u2028is safe', false],
    ['  ', false],
    ['\u3164', false],
    ['L\u034Fobe', false],
  ])('may be called %j: %s', async (name, allowed) => {
    const client = provider.Client.find(NAMED_CLIENT_ID + encodeURIComponent(name));
    if (allowed) await expect(client).resolves.toMatchObject({ clientName: name });
    else await expect(client).rejects.toThrow('invalid_client');
  });

  it('cannot make the server load a file from another site', async () => {
    await expect(provider.Client.find(FOREIGN_KEYS_CLIENT_ID)).rejects.toThrow('invalid_client');
  });

  it('needs an id that the database can keep', async () => {
    await expect(provider.Client.find(LONG_CLIENT_ID)).rejects.toThrow('invalid_client');
  });

  it('still signs in, without renewal, when its own scope leaves offline_access out', async () => {
    const { params } = await signedInBrowser().signIn(authorize({ client_id: NARROW_CLIENT_ID }));
    expect((await redeem(params, NARROW_CLIENT_ID)).refresh_token).toBeUndefined();
  });

  it('can be looked up outside a request, as the consent page does', async () => {
    await expect(provider.Client.find(CLIENT_ID)).resolves.toMatchObject({ clientName: 'Client' });
  });
});
