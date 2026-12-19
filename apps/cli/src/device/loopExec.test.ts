import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveLoopExec } from './loopExec';

describe('Loop terminal credentials', () => {
  const auth = { serverUrl: 'https://app.test', token: 'login', tokenType: 'apiKey' } as const;
  const options = { deviceId: 'd1', gatewayEngine: 'go-v1', workspaceId: 'ws1' };
  const ticket = (token: string, gatewayUrl = 'https://gw.test') =>
    Response.json({ token, expiresAtMs: Date.now() + 60000, gatewayUrl });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('keeps the original gateway by default and prevents a manual override from receiving a new ticket', async () => {
    vi.stubEnv('LOBEHUB_DEVICE_GATEWAY_ENGINE', undefined);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(resolveLoopExec(auth, { deviceId: 'd1' })).resolves.toBeUndefined();
    await expect(
      resolveLoopExec(auth, { ...options, gateway: 'https://untrusted.test' }),
    ).rejects.toThrow('Remove --gateway');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('binds each bridge connection to a fresh terminal and refuses a changed gateway', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ticket('one'))
      .mockResolvedValueOnce(ticket('two'))
      .mockResolvedValueOnce(ticket('other', 'https://other.test'));
    vi.stubGlobal('fetch', fetch);
    const terminal = await resolveLoopExec(auth, options);
    expect(terminal?.gatewayUrl).toEqual('https://gw.test');
    await expect(terminal?.getToken()).resolves.toBe('one');
    await expect(terminal?.getToken()).resolves.toBe('two');
    await expect(terminal?.getToken()).rejects.toThrow('gateway changed');
    const ids = fetch.mock.calls.map(([url, init]) => {
      expect(url).toBe('https://app.test/api/loop/v1/tickets/terminal');
      expect(init.headers['X-Workspace-Id']).toBe('ws1');
      const body = JSON.parse(init.body);
      expect(body).toMatchObject({ access: 'write', deviceId: 'd1' });
      return body.terminalId;
    });
    expect(new Set(ids).size).toBe(3);
  });
});
