/**
 * @vitest-environment node
 *
 * Boots the real provider (`createOIDCProvider`) on the real Drizzle adapter over a PGlite
 * database and opens the device authorization URL in a browser.
 *
 * That GET renders the device-code form, whose xsrf secret goes into a provider session, and a
 * session row needs a user. `oidcSignInGate` therefore signs a browser in before it gets here;
 * if a request without a user arrives anyway, the failed write must not log the secret.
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

import { oidcSessions, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

const USER_ID = 'device-session-user';

const { authEnvMock, getUserAuth } = vi.hoisted(() => {
  // cookies are signed with the key vault secret
  process.env.KEY_VAULTS_SECRET ||= 'ZHVtbXlrZXl2YXVsdHNzZWNyZXRmb3J0ZXN0czEyMzQ=';
  return { authEnvMock: { ENABLE_OIDC: true, JWKS_KEY: '' }, getUserAuth: vi.fn() };
});

vi.mock('@/envs/auth', () => ({ authEnv: authEnvMock }));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'http://localhost:3010' } }));
vi.mock('@/server/services/projectReview/sites', () => ({ findSiteForOrigin: vi.fn() }));
vi.mock('@lobechat/utils/server', () => ({ getUserAuth }));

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
  await db.insert(users).values({ id: USER_ID });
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

describe('opening the device authorization URL in a browser', () => {
  it('shows the device-code form to a signed-in user', async () => {
    getUserAuth.mockResolvedValue({ userId: USER_ID });

    const response = await fetch(`${origin}/oidc/device/auth`, { redirect: 'manual' });

    expect(response.status).toBe(302);
    const form = new URL(response.headers.get('location')!, origin);
    expect(form.pathname).toBe('/oauth/device');

    const row = await storedSession(sessionIdOf(sessionCookie(response))!);
    expect(row.userId).toBe(USER_ID);
    expect((row.data as any).state.secret).toBe(form.searchParams.get('xsrf'));
  });

  it('does not log the xsrf secret when the session has no user to belong to', async () => {
    getUserAuth.mockResolvedValue({});

    const response = await fetch(`${origin}/oidc/device/auth`, { redirect: 'manual' });

    expect(response.status).toBe(500);
    expect(loggedErrors()).toContain('model=Session');
    expect(loggedErrors()).toContain('code=23502');
    expect(loggedErrors()).not.toContain('"secret"');
  });
});
