// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RouteRequest } from '@/server/utils/routeRequest';

import { forwardToOidcService } from './forward';

const mocks = vi.hoisted(() => ({ getUserAuth: vi.fn() }));
vi.mock('@lobechat/utils/server', () => ({ getUserAuth: mocks.getUserAuth }));

const service = { baseUrl: 'http://oidc.test', token: 'credential' };
const open = (path: string) =>
  forwardToOidcService(
    new Request(`https://app.test${path}`, { headers: { cookie: 'a=b' } }) as RouteRequest,
    service,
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

  it('names a credential that the service does not accept', async () => {
    const refused = new Response(null, { headers: { 'x-lobe-oidc-refused': '1' }, status: 401 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(refused));

    await open('/oidc/token');

    expect(logged()).toContain('OIDC_SERVICE_TOKEN');
  });
});
