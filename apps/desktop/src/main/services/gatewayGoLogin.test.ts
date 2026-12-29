import { afterEach, describe, expect, it, vi } from 'vitest';

import { goGatewayLogin } from './gatewayGoLogin';

const session = (engine?: 'go-v1') => ({
  endpoint: { ...(engine && { engine }), source: 'server' as const, url: 'https://gw.test' },
  serverUrl: 'https://app.test',
});

afterEach(() => vi.unstubAllGlobals());

describe('goGatewayLogin', () => {
  it('leaves the login of any other gateway alone', () => {
    expect(goGatewayLogin(session(), async () => 'login', 'laptop')).toEqual({});
  });

  it('dials with a ticket, and never with the login', async () => {
    const fetchMock = vi.fn(async () => Response.json({ token: 'ticket' }));
    vi.stubGlobal('fetch', fetchMock);
    const { getToken, requireFreshToken, tokenType } = goGatewayLogin(
      session('go-v1'),
      async () => 'login',
      'laptop',
      'team',
    );
    expect(tokenType).toBe('jwt');
    // The login the client was created with is no ticket.
    expect(requireFreshToken).toBe(true);
    await expect(getToken!()).resolves.toBe('ticket');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      'https://app.test/api/agent-runtime/v1/tickets/device',
      expect.objectContaining({ headers: expect.objectContaining({ 'X-Workspace-Id': 'team' }) }),
    );
    const signedOut = goGatewayLogin(session('go-v1'), async () => null, 'laptop');
    await expect(signedOut.getToken!()).rejects.toThrow('No current login');
  });
});
