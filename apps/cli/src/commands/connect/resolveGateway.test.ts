import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLoopGatewayOptions } from './resolveGateway';

const credentials = {
  serverUrl: 'https://account.test',
  token: 'initial',
  tokenType: 'jwt',
} as const;
const ticket = {
  gatewayUrl: 'https://gateway.test',
  token: 'scoped',
  expiresAtMs: Date.now() + 60_000,
};

afterEach(() => vi.unstubAllGlobals());

describe('Go gateway options for main and restored device connections', () => {
  it('keeps legacy discovery independent of Go tickets and extensions', () => {
    const options = createLoopGatewayOptions({
      getAuth: () => credentials,
      getFreshMainToken: vi.fn(),
      loop: false,
    });
    expect(options).toEqual({
      issueLoopTicket: undefined,
      loopDirectoryV1: false,
      loopFileVersionV1: false,
      loopSkillV1: false,
      terminalRpc: false,
    });
  });

  it('uses the refreshed account and scopes each ticket to just that dial', async () => {
    const fetchTicket = vi.fn(async () => Response.json(ticket));
    vi.stubGlobal('fetch', fetchTicket);
    let token = 'stale';
    const options = createLoopGatewayOptions({
      getAuth: () => ({ ...credentials, token }),
      getFreshMainToken: async () => {
        token = 'current';
        return token;
      },
      loop: true,
    });
    expect(options).toMatchObject({
      loopDirectoryV1: true,
      loopFileVersionV1: true,
      loopSkillV1: true,
      terminalRpc: true,
    });
    await options.issueLoopTicket!('share', 'ws');
    await options.issueLoopTicket!('personal');
    expect(fetchTicket).toHaveBeenCalledTimes(2);
    for (const [call, deviceId, headers] of [
      [1, 'share', { 'X-Workspace-Id': 'ws' }],
      [2, 'personal', {}],
    ] as const) {
      expect(fetchTicket).toHaveBeenNthCalledWith(
        call,
        'https://account.test/api/loop/v1/tickets/device',
        expect.objectContaining({
          headers: { 'Content-Type': 'application/json', 'Oidc-Auth': 'current', ...headers },
          body: JSON.stringify({ deviceId }),
        }),
      );
    }
  });

  it('never sends the stale credential on refresh failure', async () => {
    const fetchTicket = vi.fn();
    vi.stubGlobal('fetch', fetchTicket);
    const options = createLoopGatewayOptions({
      getAuth: () => credentials,
      getFreshMainToken: async () => undefined,
      loop: true,
    });
    await expect(options.issueLoopTicket!('personal')).rejects.toThrow('No current account token');
    expect(fetchTicket).not.toHaveBeenCalled();
  });

  it('supports external-only API key devices without advertising local tools', async () => {
    const fetchTicket = vi.fn(async () => Response.json(ticket));
    vi.stubGlobal('fetch', fetchTicket);
    const getFreshMainToken = vi.fn();
    const options = createLoopGatewayOptions({
      getAuth: () => ({ ...credentials, tokenType: 'apiKey' }),
      getFreshMainToken,
      loop: true,
      externalOnly: true,
    });
    expect(options).toMatchObject({
      loopDirectoryV1: false,
      loopFileVersionV1: false,
      loopSkillV1: false,
      terminalRpc: false,
    });
    await options.issueLoopTicket!('external');
    expect(getFreshMainToken).not.toHaveBeenCalled();
    expect(fetchTicket).toHaveBeenCalledWith(
      'https://account.test/api/loop/v1/tickets/device',
      expect.objectContaining({
        headers: { 'Content-Type': 'application/json', 'X-API-Key': 'initial' },
      }),
    );
  });
});
