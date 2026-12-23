/**
 * @vitest-environment node
 *
 * Boots the real provider configuration with the issuer moved off APP_URL
 * (`OIDC_ISSUER_ORIGIN`) and checks that a grant created before the move keeps
 * answering with the old issuer — on sign-in, on refresh and in JWT access tokens —
 * while a grant created after it gets the new one.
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
const OLD_ISSUER = 'http://localhost:3010/oidc';
const NEW_ISSUER = 'http://id.localhost:3010/oidc';

const { authEnvMock, store } = vi.hoisted(() => ({
  authEnvMock: {
    ENABLE_OIDC: true,
    JWKS_KEY: '',
    OIDC_ISSUER_ORIGIN: 'http://id.localhost:3010',
  },
  store: new Map<string, any>(),
}));

const { recordLoginToken } = vi.hoisted(() => ({ recordLoginToken: vi.fn() }));

vi.mock('@lobechat/observability-otel/modules/login-token', () => ({ recordLoginToken }));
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
const { validateOIDCJWT } = await import('./jwt');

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

/** A code + PKCE sign-in on a grant; `beforeMove` stores the grant as it was before issuers were recorded. */
const signIn = async ({ beforeMove }: { beforeMove: boolean }) => {
  const client = await provider.Client.find(CLIENT_ID);
  if (!client) throw new Error(`Missing OIDC test client: ${CLIENT_ID}`);
  const grant = new provider.Grant({ accountId: USER_ID, clientId: CLIENT_ID });
  grant.addOIDCScope('openid profile offline_access');
  grant.addResourceScope('urn:lobehub:chat', 'openid profile offline_access');
  const grantId = await grant.save();
  if (beforeMove) delete store.get(`Grant:${grantId}`).lobeIssuer;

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

describe('issuer move', () => {
  it('is built on the new issuer', () => {
    expect(provider.issuer).toBe(NEW_ISSUER);
  });

  it('keeps a grant created before the move on the old issuer, across refreshes', async () => {
    const tokens = await signIn({ beforeMove: true });
    expect(issuers(tokens)).toEqual([OLD_ISSUER, OLD_ISSUER]);

    const refreshed = await refresh(tokens.refresh_token);
    expect(issuers(refreshed)).toEqual([OLD_ISSUER, OLD_ISSUER]);

    const again = await refresh(refreshed.refresh_token);
    expect(issuers(again)).toEqual([OLD_ISSUER, OLD_ISSUER]);
  });

  it('gives a grant created after the move the new issuer', async () => {
    const tokens = await signIn({ beforeMove: false });
    expect(issuers(tokens)).toEqual([NEW_ISSUER, NEW_ISSUER]);

    expect(issuers(await refresh(tokens.refresh_token))).toEqual([NEW_ISSUER, NEW_ISSUER]);
  });

  it.each([true, false])(
    'issues access tokens the login token audit passes (grant from before the move: %s)',
    async (beforeMove) => {
      recordLoginToken.mockClear();
      const { access_token } = await signIn({ beforeMove });

      await expect(validateOIDCJWT(access_token)).resolves.toMatchObject({ userId: USER_ID });
      expect(recordLoginToken).toHaveBeenCalledExactlyOnceWith({
        kind: 'access',
        surface: 'unknown',
        verdict: 'pass',
      });
    },
  );

  it('serves discovery with the new issuer by default', async () => {
    const response = await fetch(`${origin}/.well-known/openid-configuration`);
    expect(((await response.json()) as { issuer: string }).issuer).toBe(NEW_ISSUER);
  });
});
