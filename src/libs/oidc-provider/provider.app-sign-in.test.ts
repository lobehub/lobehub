/**
 * @vitest-environment node
 *
 * Boots the real provider configuration and walks an app's sign-in over HTTP, standing in for the
 * app sign-in route (`/test/login/`) and the consent page (`/test/consent/`).
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const USER_ID = 'user_app';
/** A web-type client, like Lobot Desktop: nothing but the login prompt makes it stop and ask. */
const APP_CLIENT_ID = 'lobehub-desktop';
const APP_REDIRECT_URI = 'http://localhost:3210/oidc/callback/desktop';
const APP_SIGN_IN_PATH = '/oidc/app-sign-in/';

const { authEnvMock } = vi.hoisted(() => ({
  authEnvMock: { ENABLE_OIDC: true, JWKS_KEY: '' },
}));

/** Give a built-in client sign-in pages of its own; the open-source default lists none. */
vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  BUSINESS_OIDC_APP_SIGN_INS: [
    {
      appName: 'Example',
      clientIds: ['lobehub-desktop', 'lobehub-mobile'],
      signInPath: '/signin/example',
      signUpPath: '/signup/example',
    },
  ],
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

const { createOIDCProvider } = await import('./provider');

let provider: Awaited<ReturnType<typeof createOIDCProvider>>;
let server: Server;
let origin: string;

const browser = () => {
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
    const location = response.headers.get('location');
    return { location: location ?? undefined, status: response.status };
  };
  return { visit };
};

const authorize = (clientId: string, redirectUri: string, extra: Record<string, string> = {}) => {
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    client_id: clientId,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid profile',
    state: 'state-1',
    ...extra,
  });
  return `/oidc/auth?${query}`;
};

const pathOf = (location: string | undefined) => new URL(location!, origin).pathname;
const uidOf = (location: string | undefined) => pathOf(location).split('/').pop()!;

/** Sign in and consent once, the way a first sign-in to the client goes. */
const signInOnce = async (visit: ReturnType<typeof browser>['visit'], path: string) => {
  const login = await visit(path);
  const consent = await visit(
    pathOf((await visit(`/test/login/${uidOf(login.location)}`)).location),
  );
  const done = await visit(
    pathOf((await visit(`/test/consent/${uidOf(consent.location)}`)).location),
  );
  return done.location;
};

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
  const { key_ops: _, ...privateJwk } = await crypto.subtle.exportKey('jwk', privateKey);
  authEnvMock.JWKS_KEY = JSON.stringify({
    keys: [{ ...privateJwk, alg: 'RS256', kid: 'test', use: 'sig' }],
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
      const grant = new provider.Grant({
        accountId: details.session!.accountId,
        clientId: details.params.client_id as string,
      });
      grant.addOIDCScope(((details.prompt.details.missingOIDCScope as string[]) ?? []).join(' '));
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
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
});

describe('app sign-in confirmation', () => {
  it('asks again who is signing in on the second sign-in instead of authorizing silently', async () => {
    const { visit } = browser();
    const first = await signInOnce(visit, authorize(APP_CLIENT_ID, APP_REDIRECT_URI));
    expect(first?.startsWith(APP_REDIRECT_URI)).toBe(true);

    const again = await visit(authorize(APP_CLIENT_ID, APP_REDIRECT_URI));

    expect(pathOf(again.location).startsWith(APP_SIGN_IN_PATH)).toBe(true);
  });

  it('finishes with one confirmation on the second sign-in, reusing the earlier consent', async () => {
    const { visit } = browser();
    await signInOnce(visit, authorize(APP_CLIENT_ID, APP_REDIRECT_URI));

    const again = await visit(authorize(APP_CLIENT_ID, APP_REDIRECT_URI));
    const resume = await visit(`/test/login/${uidOf(again.location)}`);
    const done = await visit(pathOf(resume.location));

    expect(done.location?.startsWith(APP_REDIRECT_URI)).toBe(true);
    expect(new URL(done.location!).searchParams.get('code')).toEqual(expect.any(String));
  });

  it('answers a silent re-authorization with login_required', async () => {
    const { visit } = browser();
    await signInOnce(visit, authorize(APP_CLIENT_ID, APP_REDIRECT_URI));

    const silent = await visit(authorize(APP_CLIENT_ID, APP_REDIRECT_URI, { prompt: 'none' }));

    expect(new URL(silent.location!).searchParams.get('error')).toBe('login_required');
  });

  it('asks a native app to confirm the account before its own consent step', async () => {
    const { visit } = browser();
    const nativeRedirect = 'com.lobehub.app://auth/callback';
    await signInOnce(visit, authorize('lobehub-mobile', nativeRedirect));

    const again = await visit(authorize('lobehub-mobile', nativeRedirect));
    const interaction = await provider.Interaction.find(uidOf(again.location));

    // Native clients are asked for consent every time, and the consent page submits itself for
    // built-in apps, so the login prompt is the one that shows the account and the switch.
    expect(pathOf(again.location).startsWith(APP_SIGN_IN_PATH)).toBe(true);
    expect(interaction?.prompt.name).toBe('login');
  });

  it('still signs clients without sign-in pages in silently the second time', async () => {
    const { visit } = browser();
    const marketRedirect = 'http://localhost:8787/lobehub-oidc/consent/callback';
    await signInOnce(visit, authorize('lobehub-market', marketRedirect));

    const again = await visit(authorize('lobehub-market', marketRedirect));

    expect(again.location?.startsWith(marketRedirect)).toBe(true);
  });
});
