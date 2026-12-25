/**
 * @vitest-environment node
 *
 * Boots the real provider configuration and checks that a grant keeps answering
 * with the issuer it was created under, on sign-in, on refresh and in JWT access
 * tokens: the separate OIDC service leaves grants of its own domain in the tables.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type * as BusinessConst from '@lobechat/business-const';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const CLIENT_ID = 'native-app';
const REDIRECT_URI = 'http://127.0.0.1:53682/callback';
const USER_ID = 'user_native';
const OWN_ISSUER = 'http://localhost:3010/oidc';
const SERVICE_ISSUER = 'http://id.localhost:3010';

const { authEnvMock, store } = vi.hoisted(() => ({
  authEnvMock: { ENABLE_OIDC: true, JWKS_KEY: '' },
  store: new Map<string, any>(),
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
vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<typeof BusinessConst>()),
  BUSINESS_OIDC_CLIENTS: [
    {
      application_type: 'native',
      client_id: 'native-app',
      client_name: 'Native App',
      grant_types: ['authorization_code', 'refresh_token'],
      redirect_uris: ['http://127.0.0.1/callback'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
  ],
}));

/** In memory, with the grant issuer bookkeeping the Drizzle adapter does. */
vi.mock('@/libs/oidc-provider/adapter', async () => {
  const { rememberGrantIssuer, withGrantIssuer } = await import('@/libs/oidc-provider/grantIssuer');
  const key = (model: string, id: string) => `${model}:${id}`;

  class MemoryAdapter {
    constructor(private readonly model: string) {}
    async upsert(id: string, payload: any) {
      const previous = store.get(key(this.model, id));
      store.set(
        key(this.model, id),
        this.model === 'Grant' ? withGrantIssuer(payload, previous) : { ...payload },
      );
    }
    async find(id: string) {
      const data = store.get(key(this.model, id));
      if (this.model === 'Grant') rememberGrantIssuer(id, data);
      return data;
    }
    async findByUid() {}
    async findByUserCode() {}
    async consume(id: string) {
      const payload = store.get(key(this.model, id));
      if (payload) payload.consumed = Math.floor(Date.now() / 1000);
    }
    async destroy(id: string) {
      store.delete(key(this.model, id));
    }
    async revokeByGrantId() {}
  }

  return { DrizzleAdapter: { createAdapterFactory: () => MemoryAdapter } };
});

const { createOIDCProvider } = await import('./provider');

let provider: Awaited<ReturnType<typeof createOIDCProvider>>;
let server: Server;
let origin: string;

const form = (body: Record<string, string>) =>
  fetch(`${origin}/oidc/token`, {
    body: new URLSearchParams(body),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    method: 'POST',
  });

type Tokens = { access_token: string; id_token: string; refresh_token: string };

/** A code + PKCE sign-in; `stored` replaces the issuer in the grant, `null` removes it. */
const signIn = async ({ stored }: { stored?: string | null } = {}) => {
  const client = await provider.Client.find(CLIENT_ID);
  if (!client) throw new Error(`Missing OIDC test client: ${CLIENT_ID}`);
  const grant = new provider.Grant({ accountId: USER_ID, clientId: CLIENT_ID });
  grant.addOIDCScope('openid profile offline_access');
  grant.addResourceScope('urn:lobehub:chat', 'openid profile offline_access');
  const grantId = await grant.save();
  const row = store.get(`Grant:${grantId}`);
  if (stored === null) delete row.lobeIssuer;
  else if (stored) row.lobeIssuer = stored;

  const verifier = randomBytes(32).toString('base64url');
  const code = await new provider.AuthorizationCode({
    accountId: USER_ID,
    client,
    codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
    codeChallengeMethod: 'S256',
    grantId,
    gty: 'authorization_code',
    redirectUri: REDIRECT_URI,
    resource: 'urn:lobehub:chat',
    scope: 'openid profile offline_access',
  }).save();

  const response = await form({
    client_id: CLIENT_ID,
    code,
    code_verifier: verifier,
    grant_type: 'authorization_code',
    redirect_uri: REDIRECT_URI,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Tokens;
};

const refresh = async (refreshToken: string) => {
  const response = await form({
    client_id: CLIENT_ID,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Tokens;
};

const issuers = (tokens: Tokens) => [
  decodeJwt(tokens.id_token).iss,
  decodeJwt(tokens.access_token).iss,
];

beforeAll(async () => {
  const { privateKey } = await crypto.subtle.generateKey(
    {
      hash: 'SHA-256',
      modulusLength: 2048,
      name: 'RSASSA-PKCS1-v1_5',
      publicExponent: new Uint8Array([1, 0, 1]),
    },
    true,
    ['sign', 'verify'],
  );
  const privateJwk = await crypto.subtle.exportKey('jwk', privateKey);
  authEnvMock.JWKS_KEY = JSON.stringify({
    keys: [{ ...privateJwk, alg: 'RS256', kid: 'test', use: 'sig' }],
  });
  provider = await createOIDCProvider({} as any);
  server = createServer(provider.callback());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
});

describe('issuer of a grant', () => {
  it('names itself in a login of its own, across refreshes', async () => {
    const tokens = await signIn();
    expect(issuers(tokens)).toEqual([OWN_ISSUER, OWN_ISSUER]);
    expect(issuers(await refresh(tokens.refresh_token))).toEqual([OWN_ISSUER, OWN_ISSUER]);
  });

  it('takes a grant without a recorded issuer for one of its own', async () => {
    const tokens = await signIn({ stored: null });
    expect(issuers(tokens)).toEqual([OWN_ISSUER, OWN_ISSUER]);
    expect(issuers(await refresh(tokens.refresh_token))).toEqual([OWN_ISSUER, OWN_ISSUER]);
  });

  it('keeps the issuer of a login at the separate service, across refreshes', async () => {
    const tokens = await signIn({ stored: SERVICE_ISSUER });
    expect(issuers(tokens)).toEqual([SERVICE_ISSUER, SERVICE_ISSUER]);

    const refreshed = await refresh(tokens.refresh_token);
    expect(issuers(refreshed)).toEqual([SERVICE_ISSUER, SERVICE_ISSUER]);
    expect(issuers(await refresh(refreshed.refresh_token))).toEqual([
      SERVICE_ISSUER,
      SERVICE_ISSUER,
    ]);
  });

  it('describes itself, whatever grants it serves', async () => {
    const response = await fetch(`${origin}/.well-known/openid-configuration`);
    expect(((await response.json()) as { issuer: string }).issuer).toBe(OWN_ISSUER);
  });
});
