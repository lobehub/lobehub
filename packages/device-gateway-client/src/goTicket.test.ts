import { afterEach, describe, expect, it, vi } from 'vitest';

import { requestGoGatewayTicket } from './goTicket';

const auth = { serverUrl: 'https://app.test/base/', token: 'login', tokenType: 'jwt' as const };

afterEach(() => vi.unstubAllGlobals());

describe('requestGoGatewayTicket', () => {
  it('sends the login only to the server of that login', async () => {
    const fetchMock = vi.fn(async () => Response.json({ token: 'ticket' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      requestGoGatewayTicket(auth, { deviceId: 'laptop', kind: 'device' }, 'team'),
    ).resolves.toBe('ticket');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      'https://app.test/base/api/agent-runtime/v1/tickets/device',
      expect.objectContaining({
        body: '{"deviceId":"laptop"}',
        headers: {
          'Content-Type': 'application/json',
          'Oidc-Auth': 'login',
          'X-Workspace-Id': 'team',
        },
        redirect: 'error',
      }),
    );
  });

  it('names an API key as such', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ token: 'ticket' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await requestGoGatewayTicket(
      { ...auth, tokenType: 'apiKey' },
      { access: 'write', deviceId: 'laptop', kind: 'terminal', terminalId: 't1' },
    );
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://app.test/base/api/agent-runtime/v1/tickets/terminal');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'X-API-Key': 'login' });
    expect(JSON.parse(init.body as string)).toEqual({
      access: 'write',
      deviceId: 'laptop',
      terminalId: 't1',
    });
  });

  it('passes on the reason of a refusal that the caller can do something about', async () => {
    const reason = 'Running commands on this device needs approval.';
    vi.stubGlobal('fetch', async () =>
      Response.json({ error: 'FORBIDDEN', message: reason }, { status: 403 }),
    );
    await expect(
      requestGoGatewayTicket(auth, { deviceId: 'laptop', kind: 'device' }),
    ).rejects.toThrow(`Device gateway ticket denied (403): ${reason}`);
  });

  it('fails without a ticket', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    const ask = (changes = {}) =>
      requestGoGatewayTicket({ ...auth, ...changes }, { deviceId: 'laptop', kind: 'device' });
    await expect(ask()).rejects.toThrow('403');
    fetchMock.mockResolvedValue(Response.json({}));
    await expect(ask()).rejects.toThrow('Invalid');
    fetchMock.mockClear();
    await expect(ask({ tokenType: 'serviceToken' })).rejects.toThrow('account login');
    await expect(ask({ serverUrl: 'not a url' })).rejects.toThrow('account login');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
