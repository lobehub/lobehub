// @vitest-environment node
import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  GET as callbackPage,
  POST as complete,
} from '@/server/routeHandlers/oauth/market/callback/route';
import { GET as start } from '@/server/routeHandlers/oauth/market/start/route';

const APP = 'https://app.example.test';
const MARKET = 'http://market.internal';
const START_URL = `${APP}/oauth/market/start?provider=github&intent=sealed-intent`;
const LAUNCH_URL = 'https://market.example.test/api/connect/github/start?code=sealed-launch';

const { appEnv, generateTrustedClientToken, getSession } = vi.hoisted(() => ({
  appEnv: { APP_URL: '' },
  generateTrustedClientToken: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock('@/auth', () => ({ auth: { api: { getSession } } }));
vi.mock('@/envs/app', () => ({ appEnv }));
vi.mock('@/libs/trusted-client', () => ({ generateTrustedClientToken }));

const upstream = vi.fn<typeof fetch>();

const signedIn = (sessionId = 'session-1', userId = 'user-1') => ({
  session: { id: sessionId },
  user: { email: 'member@example.test', id: userId, name: 'Member' },
});

const sessionBinding = (sessionId: string, userId = 'user-1') =>
  createHash('sha256')
    .update(JSON.stringify([userId, sessionId]))
    .digest('hex');

const failure = (reason: string) => `/oauth/callback/error?reason=market_connect_${reason}`;

const startFlow = async () => {
  upstream.mockResolvedValueOnce(Response.json({ authorize_url: LAUNCH_URL, success: true }));
  const response = await start(new Request(START_URL));
  const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
  const [name, browser] = cookie.split('=') as [string, string];
  return { browser, cookie, flow: name.slice(-24), response };
};

const post = (
  { cookie, flow }: { cookie: string; flow: string },
  { origin = APP }: { origin?: string } = {},
) =>
  complete(
    new Request(`${APP}/oauth/market/callback`, {
      body: new URLSearchParams({ flow, provider: 'github', receipt: 'sealed-receipt' }),
      headers: { cookie, origin },
      method: 'POST',
    }),
  );

const lastCall = () => {
  const [url, init] = upstream.mock.lastCall!;
  return { body: JSON.parse(init!.body as string), headers: init!.headers, url: String(url) };
};

describe('Market connection in the browser', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    appEnv.APP_URL = `${APP}/`;
    vi.stubEnv('MARKET_INTERNAL_URL', MARKET);
    vi.stubGlobal('fetch', upstream);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    generateTrustedClientToken.mockReturnValue('trust-token');
    getSession.mockResolvedValue(signedIn());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('asks a signed-out visitor to sign in and comes back to the link', async () => {
    getSession.mockResolvedValue(null);

    const response = await start(new Request(START_URL));

    const location = new URL(response.headers.get('location')!);
    expect(location.origin).toBe(APP);
    expect(location.searchParams.get('callbackUrl')).toBe(START_URL);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('sends the initiator on to Market, bound to this sign-in and browser', async () => {
    const { browser, response } = await startFlow();

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(LAUNCH_URL);
    expect(response.headers.get('set-cookie')).toMatch(
      /^__Host-market_connect_[\da-f]{24}=[\da-f]{64}; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    expect(generateTrustedClientToken).toHaveBeenCalledWith({
      email: 'member@example.test',
      name: 'Member',
      userId: 'user-1',
    });
    expect(lastCall()).toEqual({
      body: {
        browser_binding: browser,
        intent: 'sealed-intent',
        session_binding: sessionBinding('session-1'),
      },
      headers: expect.objectContaining({ 'x-lobe-trust-token': 'trust-token' }),
      url: `${MARKET}/api/connect/github/start`,
    });
  });

  it.each([
    [403, 'CONNECT_ACCOUNT_MISMATCH', 'account_mismatch'],
    [403, 'INVALID_CONNECT_SESSION', 'expired'],
    [500, 'INITIATE_FAILED', 'unavailable'],
  ])('explains a refusal of Market: %d %s', async (status, code, reason) => {
    upstream.mockResolvedValueOnce(Response.json({ error: { code }, success: false }, { status }));

    const response = await start(new Request(START_URL));

    expect(response.headers.get('location')).toBe(failure(reason));
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it.each(['provider=git/hub&intent=x', 'provider=github&intent=a.b', 'provider=github'])(
    'refuses a malformed link: %s',
    async (query) => {
      const response = await start(new Request(`${APP}/oauth/market/start?${query}`));
      expect(response.headers.get('location')).toBe(failure('expired'));
      expect(getSession).not.toHaveBeenCalled();
    },
  );

  it('keeps the provider answer in the fragment until the page posts it back', async () => {
    const response = callbackPage();
    const csp = response.headers.get('content-security-policy')!;

    expect(csp).toContain("form-action 'self'");
    expect(await response.text()).toContain(csp.match(/'nonce-([^']+)'/)![1]);
    expect(response.headers.get('referrer-policy')).toBe('same-origin');
  });

  it('completes the connection and returns to where it was started', async () => {
    const flow = await startFlow();
    upstream.mockResolvedValueOnce(
      Response.json({
        redirectUrl: 'http://192.168.1.5:3210/oauth/callback/success?oauth=success&provider=github',
        success: true,
      }),
    );

    const response = await post(flow);

    expect(lastCall()).toMatchObject({
      body: {
        browser_binding: flow.browser,
        receipt: 'sealed-receipt',
        session_binding: sessionBinding('session-1'),
      },
      url: `${MARKET}/api/connect/github/complete`,
    });
    // Not a redirect: the callback page's `form-action 'self'` would block it.
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(
      'content="0;url=http://192.168.1.5:3210/oauth/callback/success?oauth=success&#38;provider=github"',
    );
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('shows the success page when no return address was given', async () => {
    const flow = await startFlow();
    upstream.mockResolvedValueOnce(Response.json({ success: true }));

    const response = await post(flow);

    expect(response.headers.get('location')).toBe('/oauth/callback/success?provider=github');
  });

  it.each([
    ['this app', APP],
    ['a self-hosted app', 'http://192.168.1.5:3210'],
  ])('does not show the success page of %s for a denied authorization', async (_name, origin) => {
    const flow = await startFlow();
    upstream.mockResolvedValueOnce(
      Response.json({
        error: 'denied',
        redirectUrl: `${origin}/oauth/callback/success?provider=github&oauth=error`,
        success: false,
      }),
    );

    const response = await post(flow);

    expect(response.headers.get('location')).toBe(failure('failed'));
  });

  it('returns a denied authorization to a page that shows failures itself', async () => {
    const flow = await startFlow();
    const redirectUrl = `${APP}/oauth/callback/social?provider=github&oauth=error&error=denied`;
    upstream.mockResolvedValueOnce(Response.json({ redirectUrl, success: false }));

    const response = await post(flow);

    expect(await response.text()).toContain('/oauth/callback/social?');
  });

  it.each([
    ['this app', APP],
    ['a self-hosted app', 'http://192.168.1.5:3210'],
  ])('tells %s that adding an account was denied', async (_name, origin) => {
    const flow = await startFlow();
    upstream.mockResolvedValueOnce(
      Response.json({
        redirectUrl: `${origin}/oauth/callback/success?provider=github&flow=account&oauth=error&error=denied`,
        success: false,
      }),
    );

    const response = await post(flow);

    expect(await response.text()).toContain(
      `content="0;url=${origin}/oauth/callback/success?provider=github&#38;flow=account&#38;oauth=error&#38;error=denied&#38;reason=market_connect_failed"`,
    );
  });

  it.each(['https://lobehub.com', 'https://app.lobehub.com'])(
    'completes on %s a connection of the official cloud started on either host',
    async (origin) => {
      appEnv.APP_URL = 'https://app.lobehub.com';
      const flow = await startFlow();
      expect(flow.cookie).toMatch(/^__Secure-market_connect_/);
      expect(flow.response.headers.get('set-cookie')).toContain('; Domain=lobehub.com;');
      upstream.mockResolvedValueOnce(Response.json({ success: true }));

      const response = await post(flow, { origin });

      expect(response.headers.get('location')).toBe('/oauth/callback/success?provider=github');
      expect(response.headers.get('set-cookie')).toContain('; Domain=lobehub.com;');
    },
  );

  it('refuses an answer posted from another browser, site or sign-in', async () => {
    const flow = await startFlow();
    upstream.mockClear();

    const otherBrowser = await post({ ...flow, cookie: '' });
    const otherSite = await post(flow, { origin: 'https://evil.example.test' });
    getSession.mockResolvedValue(null);
    const signedOut = await post(flow);

    for (const response of [otherBrowser, otherSite, signedOut]) {
      expect(response.headers.get('location')).toBe(failure('expired'));
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('tells Market about a different sign-in, which refuses the answer', async () => {
    const flow = await startFlow();
    getSession.mockResolvedValue(signedIn('session-2'));
    upstream.mockResolvedValueOnce(Response.json({ success: false }, { status: 400 }));

    const response = await post(flow);

    expect(lastCall().body.session_binding).toBe(sessionBinding('session-2'));
    expect(response.headers.get('location')).toBe(failure('expired'));
  });
});
