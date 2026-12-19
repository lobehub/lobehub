import { afterEach, describe, expect, it, vi } from 'vitest';

import { isLoopDeviceGateway, requestLoopTicket } from './loopTickets';

const auth = {
  serverUrl: 'https://app.test/base/',
  token: 'account-token',
  tokenType: 'jwt',
} as const;
const device = { deviceId: 'd-1', kind: 'device' } as const;
const issued = {
  expiresAtMs: Date.now() + 60000,
  gatewayUrl: 'https://gateway.test/prefix/',
  token: 'scoped-token',
};

describe('Loop device credentials', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('only opts in explicitly and refuses ambiguous gateway settings', () => {
    expect(isLoopDeviceGateway()).toBe(false);
    expect(isLoopDeviceGateway('legacy')).toBe(false);
    expect(isLoopDeviceGateway('go-v1')).toBe(true);
    expect(() => isLoopDeviceGateway('go-v2')).toThrow();
  });

  it('sends the account credential only to the configured application and includes workspace scope', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(issued));
    vi.stubGlobal('fetch', fetch);
    const ticket = await requestLoopTicket(auth, device, 'ws-1');
    expect(fetch).toHaveBeenCalledWith(
      'https://app.test/base/api/loop/v1/tickets/device',
      expect.objectContaining({
        body: JSON.stringify({ deviceId: 'd-1' }),
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'Oidc-Auth': auth.token,
          'X-Workspace-Id': 'ws-1',
        },
        method: 'POST',
        redirect: 'error',
      }),
    );
    expect(ticket).toEqual({ ...issued, gatewayUrl: 'https://gateway.test/prefix' });
  });

  it('binds a terminal to its device, id and access mode without sending any JWT', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(issued));
    vi.stubGlobal('fetch', fetch);
    const body = { access: 'read', deviceId: device.deviceId, terminalId: 'terminal-1' } as const;
    await requestLoopTicket({ ...auth, tokenType: 'apiKey' }, { ...body, kind: 'terminal' });
    expect(fetch).toHaveBeenCalledWith(
      'https://app.test/base/api/loop/v1/tickets/terminal',
      expect.objectContaining({
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', 'X-API-Key': auth.token },
      }),
    );
  });

  it.each([
    { expiresAtMs: 0 },
    { gatewayUrl: 'https://user:pw@gateway.test' },
    { token: '' },
    { gatewayUrl: 'https://gateway.test/?token=long' },
  ])('rejects unusable credentials %o', async (override) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...issued, ...override })));
    await expect(requestLoopTicket(auth, device)).rejects.toThrow('Invalid device gateway ticket');
  });

  it('never retries denied or unscoped access through another gateway', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('', { status: 403 }));
    vi.stubGlobal('fetch', fetch);
    await expect(requestLoopTicket({ ...auth, tokenType: 'serviceToken' }, device)).rejects.toThrow(
      'Missing account credentials',
    );
    await expect(requestLoopTicket(auth, device)).rejects.toThrow('403');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
