import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as EndpointModule from '../../device/gatewayEndpoint';
import { createLoopGatewayOptions, resolveConnectGateway } from './resolveGateway';

const legacyEndpoint = { source: 'official', url: 'https://device.test' } as const;
vi.mock('../../device/gatewayEndpoint', async (importOriginal) => ({
  ...(await importOriginal<typeof EndpointModule>()),
  rememberGatewayOverride: vi.fn(() => false),
  resolveCliDeviceGateway: vi.fn(async () => ({ endpoint: legacyEndpoint, ok: true })),
}));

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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('resolveConnectGateway', () => {
  const resolve = (options: { gatewayEngine?: string; managedUrl?: string } = {}) =>
    resolveConnectGateway({ info: vi.fn(), serverUrl: credentials.serverUrl, ...options });

  it.each([
    [undefined, undefined, false],
    [undefined, 'go-v1', true],
    ['go-v1', undefined, true],
    ['legacy', 'go-v1', false],
  ])('finds the device gateway the same way for engine %s and env %s', async (flag, env, loop) => {
    vi.stubEnv('LOBEHUB_DEVICE_GATEWAY_ENGINE', env);
    await expect(resolve({ gatewayEngine: flag })).resolves.toMatchObject({
      endpoint: legacyEndpoint,
      loop,
    });
  });

  it('refuses the Go gateway for a managed device and an unknown engine for all', async () => {
    vi.stubEnv('LOBEHUB_DEVICE_GATEWAY_ENGINE', undefined);
    const managedUrl = 'https://managed.test';
    await expect(resolve({ managedUrl })).resolves.toMatchObject({ loop: false });
    await expect(resolve({ gatewayEngine: 'go-v1', managedUrl })).rejects.toThrow('--managed');
    await expect(resolve({ gatewayEngine: 'go-v2' })).rejects.toThrow('legacy or go-v1');
  });
});

describe('Go gateway connection options', () => {
  it('uses the refreshed account and scopes each ticket to just that dial', async () => {
    const fetchTicket = vi.fn(async () => Response.json(ticket));
    vi.stubGlobal('fetch', fetchTicket);
    let token = 'stale';
    const options = createLoopGatewayOptions({
      getAuth: () => ({ ...credentials, token }),
      getFreshAccountToken: async () => {
        token = 'current';
        return token;
      },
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
      getFreshAccountToken: async () => undefined,
    });
    await expect(options.issueLoopTicket!('personal')).rejects.toThrow('No current account token');
    expect(fetchTicket).not.toHaveBeenCalled();
  });

  it('supports external-only API key devices without advertising local tools', async () => {
    const fetchTicket = vi.fn(async () => Response.json(ticket));
    vi.stubGlobal('fetch', fetchTicket);
    const getFreshAccountToken = vi.fn();
    const options = createLoopGatewayOptions({
      getAuth: () => ({ ...credentials, tokenType: 'apiKey' }),
      getFreshAccountToken,
      externalOnly: true,
    });
    expect(options).toMatchObject({
      loopDirectoryV1: false,
      loopFileVersionV1: false,
      loopSkillV1: false,
      terminalRpc: false,
    });
    await options.issueLoopTicket!('external');
    expect(getFreshAccountToken).not.toHaveBeenCalled();
    expect(fetchTicket).toHaveBeenCalledWith(
      'https://account.test/api/loop/v1/tickets/device',
      expect.objectContaining({
        headers: { 'Content-Type': 'application/json', 'X-API-Key': 'initial' },
      }),
    );
  });
});
