/**
 * @vitest-environment node
 *
 * Boots the real provider (`createOIDCProvider`) on the real Drizzle adapter over a PGlite
 * database and walks the device-code pages in a browser that has not signed in to LobeHub.
 *
 * Those pages keep their xsrf secret in a provider session long before anyone signs in, so the
 * session is stored without a user. With `oidc_sessions.user_id` NOT NULL that write failed and
 * the page answered 500; the failure also logged the row, xsrf secret included.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

import { oidcSessions } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

const CLI_CLIENT_ID = 'lobehub-cli';

const { authEnvMock } = vi.hoisted(() => {
  // cookies are signed with the key vault secret
  process.env.KEY_VAULTS_SECRET ||= 'ZHVtbXlrZXl2YXVsdHNzZWNyZXRmb3J0ZXN0czEyMzQ=';
  return { authEnvMock: { ENABLE_OIDC: true, JWKS_KEY: '' } };
});

vi.mock('@/envs/auth', () => ({ authEnv: authEnvMock }));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'http://localhost:3010' } }));
vi.mock('@/server/services/projectReview/sites', () => ({ findSiteForOrigin: vi.fn() }));
// The browser carries no LobeHub sign-in, so the adapter finds no user to stamp on the session.
vi.mock('@lobechat/utils/server', () => ({ getUserAuth: vi.fn(async () => ({})) }));

// Imported after the mocks above.
const { createOIDCProvider } = await import('./provider');

let db: LobeChatDatabase;
let server: Server;
let origin: string;
let consoleError: MockInstance<typeof console.error>;

const sessionCookie = (response: Response) =>
  response.headers
    .getSetCookie()
    .filter((line) => line.startsWith('_session'))
    .map((line) => line.split(';')[0])
    .join('; ');

const sessionIdOf = (cookie: string) => /(?:^|; )_session=([^;]+)/.exec(cookie)?.[1];

const postForm = (path: string, body: Record<string, string>, cookie?: string) =>
  fetch(`${origin}${path}`, {
    body: new URLSearchParams(body),
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(cookie ? { cookie } : {}),
    },
    method: 'POST',
    redirect: 'manual',
  });

const startDeviceFlow = async () => {
  const response = await postForm('/oidc/device/auth', {
    client_id: CLI_CLIENT_ID,
    scope: 'openid profile',
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { device_code: string; user_code: string };
};

const storedSession = async (id: string) => {
  const [row] = await db.select().from(oidcSessions).where(eq(oidcSessions.id, id));
  return row;
};

/** Everything written to `console.error` during the test, as one string. */
const loggedErrors = () =>
  consoleError.mock.calls
    .flat()
    .map((arg: unknown) =>
      arg instanceof Error ? `${arg.stack} ${JSON.stringify(arg)}` : String(arg),
    )
    .join('\n');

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

  db = await getTestDB();
  const provider = await createOIDCProvider(db);
  server = createServer(provider.callback());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
});

beforeEach(() => {
  consoleError = vi.spyOn(console, 'error');
});

afterEach(() => {
  consoleError.mockRestore();
});

describe('device-code pages before sign-in', () => {
  it('stores an anonymous session for the code form and lets its xsrf through', async () => {
    const { user_code } = await startDeviceFlow();

    // The link the CLI prints: the provider auto-posts the code with a fresh xsrf secret.
    const page = await fetch(`${origin}/oidc/device?user_code=${encodeURIComponent(user_code)}`, {
      redirect: 'manual',
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    const xsrf = /name="xsrf" value="([^"]+)"/.exec(html)?.[1];
    expect(xsrf).toBeTruthy();

    const cookie = sessionCookie(page);
    const sessionId = sessionIdOf(cookie);
    expect(sessionId).toBeTruthy();

    const row = await storedSession(sessionId!);
    expect(row.userId).toBeNull();
    expect((row.data as any).state.secret).toBe(xsrf);

    // Submitting the form checks the xsrf against the stored session and moves on to confirmation.
    const submitted = await postForm('/oidc/device', { user_code, xsrf: xsrf! }, cookie);
    expect(submitted.status).toBe(302);
    const confirm = new URL(submitted.headers.get('location')!, origin);
    expect(confirm.pathname).toBe('/oauth/device/confirm');
    expect(confirm.searchParams.get('client_id')).toBe(CLI_CLIENT_ID);

    expect(loggedErrors()).not.toContain(xsrf!);
  });

  it('re-renders the form for a browser opening the device authorization URL', async () => {
    // GET on the CLI's endpoint lands on the device resume route with uid `auth`; its error page
    // is the code form again, whose xsrf secret goes into a brand-new session.
    const response = await fetch(`${origin}/oidc/device/auth`, { redirect: 'manual' });

    expect(response.status).toBe(302);
    const retry = new URL(response.headers.get('location')!, origin);
    expect(retry.pathname).toBe('/oauth/device');
    const xsrf = retry.searchParams.get('xsrf');
    expect(xsrf).toBeTruthy();

    const row = await storedSession(sessionIdOf(sessionCookie(response))!);
    expect(row.userId).toBeNull();
    expect((row.data as any).state.secret).toBe(xsrf);

    expect(loggedErrors()).not.toContain(xsrf!);
  });
});
