import { UnsecuredJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type GatewaySession, isDesktopLoopGateway, loopTicketIssuer } from '../gatewaySession';

describe('desktop Loop device sessions', () => {
  const session: GatewaySession = {
    endpoint: { source: 'server', url: 'https://app.test' },
    serverUrl: 'https://app.test',
    serverKey: 'https://app.test',
    userId: 'alice',
  };
  const jwt = (sub: string) =>
    new UnsecuredJWT({ sub, exp: Math.ceil(Date.now() / 1000) + 3600 }).encode();
  const params = (sub: string) => ({
    logger: { info: vi.fn(), warn: vi.fn() },
    tokenProvider: async () => jwt(sub),
    tokenRefresher: null,
  });
  const ticket = {
    token: 'scoped-device',
    gatewayUrl: 'https://go.test',
    expiresAtMs: Date.now() + 60000,
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('opts in only through explicit configuration', () => {
    vi.stubEnv('LOBEHUB_DEVICE_GATEWAY_ENGINE', undefined);
    expect(isDesktopLoopGateway()).toBe(false);
    vi.stubEnv('LOBEHUB_DEVICE_GATEWAY_ENGINE', 'go-v1');
    expect(isDesktopLoopGateway()).toBe(true);
  });

  it('issues a separate device ticket for personal and workspace dials', async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json(ticket));
    vi.stubGlobal('fetch', fetch);
    const issue = loopTicketIssuer(
      session,
      () => true,
      () => params('alice'),
    );
    await expect(issue('d1')).resolves.toEqual(ticket);
    await expect(issue('d2', 'workspace')).resolves.toEqual(ticket);
    expect(fetch.mock.calls[0][1].headers['X-Workspace-Id']).toBeUndefined();
    expect(fetch.mock.calls[1][1].headers['X-Workspace-Id']).toBe('workspace');
    expect(fetch.mock.calls[1][1].body).toBe(JSON.stringify({ deviceId: 'd2' }));
  });

  it('rejects a changed account before dispatch and a superseded session after dispatch', async () => {
    let current = true;
    const fetch = vi.fn().mockImplementation(async () => {
      current = false;
      return Response.json(ticket);
    });
    vi.stubGlobal('fetch', fetch);
    const issue = (sub: string) =>
      loopTicketIssuer(
        session,
        () => current,
        () => params(sub),
      )('d1');
    await expect(issue('bob')).rejects.toThrow('No current login');
    expect(fetch).not.toHaveBeenCalled();
    await expect(issue('alice')).rejects.toThrow('desktop login changed');
    await expect(issue('alice')).rejects.toThrow('desktop login changed');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
