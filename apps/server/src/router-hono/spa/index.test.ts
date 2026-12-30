import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { auth } from '@/auth';
import { hasMicroAppShell } from '@/libs/spaHtml/shells';

import app from './index';

vi.mock('@/auth', () => ({ auth: { api: { getSession: vi.fn() } } }));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.example.com' } }));
vi.mock('@/server/router-hono/extensions', () => ({
  honoExtensions: { middleware: [], mounts: [], publicPaths: [/^\/a\/[^/]+\/?$/] },
}));
vi.mock('./bootstrap', () => ({ loadSpaBootstrap: vi.fn(async () => 'user-bootstrap') }));
vi.mock('@/libs/spaHtml/shells', () => {
  const shell =
    (name: string) =>
    async ({ bootstrap, ...options }: { bootstrap?: Promise<unknown> }) =>
      new Response(
        JSON.stringify({ name, ...options, ...(bootstrap && { bootstrap: await bootstrap }) }),
        { headers: { 'content-type': 'text/html' } },
      );
  return {
    renderAuthShell: shell('auth'),
    renderMainShell: shell('main'),
    renderShareShell: shell('share'),
    hasMicroAppShell: vi.fn(),
    renderWorkbenchShell: shell('workbench'),
  };
});

let publicDir: string;

beforeAll(() => {
  publicDir = mkdtempSync(path.join(tmpdir(), 'hono-spa-public-'));
  mkdirSync(path.join(publicDir, 'acceptance'));
  writeFileSync(path.join(publicDir, 'acceptance/skill.md'), '# skill');
  writeFileSync(path.join(publicDir, 'favicon.ico'), 'ico');
  mkdirSync(path.join(publicDir, 'static/app-images'), { recursive: true });
  writeFileSync(path.join(publicDir, 'static/app-images/logo.png'), 'png');
  process.env.LOBE_PUBLIC_DIR = publicDir;
});

afterAll(() => {
  rmSync(publicDir, { force: true, recursive: true });
  delete process.env.LOBE_PUBLIC_DIR;
});

beforeEach(() => {
  vi.mocked(auth.api.getSession).mockReset();
  vi.mocked(hasMicroAppShell).mockResolvedValue(true);
});

const signedIn = () =>
  vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id: 'user-1' } } as any);

describe('SPA entry', () => {
  it('sends a signed-out visitor of a protected page to sign-in with the page as callback', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);

    const response = await app.request('/agent/agt_1?hl=ja-JP');

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location')!);
    expect(location.origin + location.pathname).toBe('https://app.example.com/signin');
    expect(location.searchParams.get('callbackUrl')).toBe(
      'https://app.example.com/agent/agt_1?hl=ja-JP',
    );
    expect(location.searchParams.get('hl')).toBe('ja-JP');
  });

  it('opens a page the hosted build lists as public to a signed-out visitor', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);

    expect((await app.request('/a/my-bot')).status).toBe(200);
    expect((await app.request('/a/my-bot/channel')).status).toBe(302);
  });

  it('renders the main shell for a signed-in visitor with the resolved variant', async () => {
    signedIn();

    const response = await app.request('/agent/agt_1', {
      headers: { 'accept-language': 'zh-CN' },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      bootstrap: 'user-bootstrap',
      isMobile: false,
      locale: 'zh-CN',
      name: 'main',
    });
  });

  it('renders a public main page without the user bootstrap', async () => {
    const response = await app.request('/acceptance/acc-1');

    expect(await response.json()).not.toHaveProperty('bootstrap');
  });

  it.each([
    ['/signin', 'auth'],
    ['/share/t/topic-1', 'share'],
    ['/verify/run-1', 'workbench'],
    ['/acceptance/acc-1', 'main'],
  ])('serves the public page %s without a session lookup', async (pathname, name) => {
    const response = await app.request(pathname);

    expect(auth.api.getSession).not.toHaveBeenCalled();
    expect((await response.json()).name).toBe(name);
  });

  it('trusts the variant and session gate of a gateway-rewritten request', async () => {
    const response = await app.request('/spa/ja-JP__1/agent/agt_1');

    expect(auth.api.getSession).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({
      bootstrap: 'user-bootstrap',
      isMobile: true,
      locale: 'ja-JP',
      name: 'main',
    });
  });

  it('serves a public file before any page routing', async () => {
    const response = await app.request('/acceptance/skill.md');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('# skill');
    expect(response.headers.get('content-type')).toContain('text/markdown');
    expect(auth.api.getSession).not.toHaveBeenCalled();
  });

  it('serves an old /app-images URL from its new static location', async () => {
    const response = await app.request('/app-images/logo.png');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('png');
  });

  it('never serves a file outside the public directory', async () => {
    signedIn();

    const response = await app.request(`/${'..%2F'.repeat(20)}etc%2Fpasswd`);

    expect(await response.json()).toMatchObject({ name: 'main' });
  });

  it.each(['/api/unknown', '/trpc', '/webapi/nope', '/oidc/unknown'])(
    'answers the unknown backend path %s with a 404 instead of the shell',
    async (pathname) => {
      const response = await app.request(pathname);

      expect(response.status).toBe(404);
      expect(auth.api.getSession).not.toHaveBeenCalled();
    },
  );

  it.each([
    '/cron/nope',
    '/mcp/foo',
    '/.well-known/openid-configuration',
    '/.well-known/oauth-authorization-server',
  ])('answers the unknown backend path %s with 404 and no session lookup', async (pathname) => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);

    const response = await app.request(pathname);

    expect(response.status).toBe(404);
    expect(auth.api.getSession).not.toHaveBeenCalled();
  });

  it.each([
    '/sw.js',
    '/favicon-missing.png',
    '/_spa/assets/does-not-exist.js',
    '/_spa-share/assets/gone.css',
    '/_spa/missing',
  ])('answers the missing asset %s with 404 instead of a page', async (pathname) => {
    signedIn();

    const response = await app.request(pathname);

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type') ?? '').not.toContain('text/html');
  });

  it('answers a request that does not accept HTML with 404 instead of a sign-in redirect', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);

    const json = await app.request('/agent', { headers: { accept: 'application/json' } });
    const navigation = await app.request('/agent', {
      headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    });
    const anything = await app.request('/agent', { headers: { accept: '*/*' } });

    expect(json.status).toBe(404);
    expect(navigation.status).toBe(302);
    expect(anything.status).toBe(302);
  });

  it('remembers an explicit hl for a browser without a locale cookie', async () => {
    signedIn();

    const response = await app.request('/agent?hl=ko-KR');

    expect(response.headers.get('set-cookie')).toMatch(/^LOBE_LOCALE=ko-KR; Path=\//);
  });
});

// Cloud serves Share and Workbench from their own Workers and ships neither shell in its image.
describe('SPA entry in a build without the Share and Workbench shells', () => {
  const iPhone =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

  beforeEach(() => {
    vi.mocked(hasMicroAppShell).mockResolvedValue(false);
  });

  it.each([
    ['/share/t/topic-1', {}, false],
    ['/verify/run-1', {}, false],
    ['/agent/agt_1/docs/doc_1', { 'user-agent': iPhone }, true],
    ['/spa/en-US__0/share/t/topic-1', {}, false],
  ])('serves the main shell for %s', async (pathname, headers, isMobile) => {
    signedIn();

    const response = await app.request(pathname, { headers });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ isMobile, name: 'main' });
  });

  it('keeps a verify run behind sign-in while share pages stay public', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);

    const verify = await app.request('/verify/run-1');
    const share = await app.request('/share/t/topic-1');

    expect(verify.status).toBe(302);
    expect(share.status).toBe(200);
    expect((await share.json()).name).toBe('main');
  });
});
