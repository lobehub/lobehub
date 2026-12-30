/**
 * @vitest-environment node
 *
 * Boots the real provider configuration (`createOIDCProvider`) with an in-memory
 * adapter and redeems a CLI pairing code (`OIDCService.createCliPairingCode`) at
 * the token endpoint the way `lh login --pair` does: it must yield the same
 * tokens as an interactive device-code login, and only once.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const CLI_CLIENT_ID = 'lobehub-cli';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const USER_ID = 'user_cli';

const { authEnvMock } = vi.hoisted(() => ({
  authEnvMock: { ENABLE_OIDC: true, JWKS_KEY: '' },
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

// Imported after the mocks above.
const { createOIDCProvider } = await import('./provider');
const { OIDCService } = await import('@/server/services/oidc');

let provider: Awaited<ReturnType<typeof createOIDCProvider>>;
let server: Server;
let origin: string;

const form = (url: string, body: Record<string, string>) =>
  fetch(url, {
    body: new URLSearchParams(body),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    method: 'POST',
  });

const redeem = (code: string) =>
  form(`${origin}/oidc/token`, {
    client_id: CLI_CLIENT_ID,
    device_code: code,
    grant_type: DEVICE_GRANT,
  });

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

describe('CLI pairing code', () => {
  it('redeems for an API access token and a refresh token, like an interactive login', async () => {
    const { code, expiresIn } = await new OIDCService(provider).createCliPairingCode(USER_ID);
    expect(expiresIn).toBeGreaterThan(0);

    const response = await redeem(code);
    expect(response.status).toBe(200);
    const tokens = (await response.json()) as { access_token: string; refresh_token?: string };

    expect(tokens.refresh_token).toEqual(expect.any(String));

    const claims = JSON.parse(
      Buffer.from(tokens.access_token.split('.')[1]!, 'base64url').toString(),
    ) as { aud: string; client_id: string; sub: string };
    expect(claims).toMatchObject({
      aud: 'urn:lobehub:chat',
      client_id: CLI_CLIENT_ID,
      sub: USER_ID,
    });

    const refreshed = await form(`${origin}/oidc/token`, {
      client_id: CLI_CLIENT_ID,
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token!,
    });
    expect(refreshed.status).toBe(200);
  });

  it('cannot be redeemed twice', async () => {
    const { code } = await new OIDCService(provider).createCliPairingCode(USER_ID);

    expect((await redeem(code)).status).toBe(200);

    const second = await redeem(code);
    expect(second.status).toBe(400);
    expect(((await second.json()) as { error: string }).error).toBe('invalid_grant');
  });

  it('rejects a code that was never minted', async () => {
    const response = await redeem('not-a-pairing-code');

    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe('invalid_grant');
  });
});
