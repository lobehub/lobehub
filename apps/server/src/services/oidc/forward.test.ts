// @vitest-environment node
import type { InternalTls } from '@lobechat/proto/tls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OidcServiceTarget } from '@/libs/oidc-provider/service';
import type { RouteRequest } from '@/server/utils/routeRequest';

import { forwardToOidcService } from './forward';

const mocks = vi.hoisted(() => ({ getUserAuth: vi.fn() }));
vi.mock('@lobechat/utils/server', () => ({ getUserAuth: mocks.getUserAuth }));

const service = { baseUrl: 'http://oidc.test', token: 'credential' };
const open = (path: string, target: OidcServiceTarget = service) =>
  forwardToOidcService(
    new Request(`https://app.test${path}`, {
      headers: { 'cookie': 'a=b', 'x-lobe-oidc-credential': 'forged' },
    }) as RouteRequest,
    target,
  );

describe('forwardToOidcService', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const logged = () => JSON.stringify(log.mock.calls.map((it) => it.map(String)));

  beforeEach(() => {
    log.mockClear();
    mocks.getUserAuth.mockResolvedValue({ userId: 'user_a' });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('says in the log what failed, but not for which authorization', async () => {
    const cause = Object.assign(new Error('connect'), { code: 'ECONNREFUSED' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed', { cause })));

    for (const path of ['/oidc/auth/some-uid', '/oidc/device/some-uid', '/oidc/reg/some-uid'])
      expect((await open(path)).status).toBe(503);

    expect(logged()).toContain('/oidc/auth');
    expect(logged()).toContain('ECONNREFUSED');
    expect(logged()).not.toContain('some-uid');
  });

  it('keeps the values of a failed query out of the log', async () => {
    mocks.getUserAuth.mockRejectedValue(new Error('Failed query: select 1\nparams: session-token'));

    expect((await open('/oidc/session/end')).status).toBe(503);

    expect(logged()).toContain('/oidc/session/end');
    expect(logged()).not.toContain('session-token');
  });

  it.each([401, 403])(
    'hides from the client that the service refuses this server: %s',
    async (status) => {
      const refused = () =>
        Promise.resolve(new Response(null, { headers: { 'x-lobe-oidc-refused': '1' }, status }));
      vi.stubGlobal('fetch', vi.fn(refused));

      expect((await open('/oidc/token')).status).toBe(503);
      expect(logged()).toContain('OIDC_SERVICE_TOKEN');

      const tls = { fetch: vi.fn(refused) } as unknown as InternalTls;
      expect((await open('/oidc/token', { baseUrl: 'https://oidc.test', tls })).status).toBe(503);
      expect(logged()).toContain('certificate');
    },
  );

  it('passes on what the service itself answers to a client', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status: 401 })));

    expect((await open('/oidc/me')).status).toBe(401);
  });

  // This server matches its routes with and without a slash at the end, the service only without.
  it('knows one form of an address outside of /oidc', async () => {
    const request = vi.fn(() => Promise.resolve(new Response('{}')));
    vi.stubGlobal('fetch', request);
    const paths = ['/oauth/connector/client-metadata.json/?a=b', '/oidc/jwks/'];
    for (const path of paths) await open(path);

    expect(request.mock.calls.map(([url]: unknown[]) => url)).toEqual([
      'http://oidc.test/oauth/connector/client-metadata.json?a=b',
      'http://oidc.test/oidc/jwks/',
    ]);
  });

  it('shows either the certificate or the token', async () => {
    const answer = () => Promise.resolve(new Response('{}'));
    const plain = vi.fn(answer);
    vi.stubGlobal('fetch', plain);
    const certified = vi.fn(answer);
    const tls = { fetch: certified } as unknown as InternalTls;
    const sent = ({ mock }: typeof plain) =>
      (mock.calls as unknown as [string, { headers: Headers; redirect: string }][]).map(
        ([url, { headers, redirect }]) => [url, headers.get('x-lobe-oidc-credential'), redirect],
      );

    await open('/oidc/jwks?a=b', { baseUrl: 'https://oidc.test/', tls });
    expect(sent(certified)).toEqual([['https://oidc.test/oidc/jwks?a=b', null, 'manual']]);
    expect(plain).not.toHaveBeenCalled();

    await open('/oidc/jwks');
    expect(sent(plain)).toEqual([['http://oidc.test/oidc/jwks', 'credential', 'manual']]);
    expect(certified).toHaveBeenCalledTimes(1);
  });
});
