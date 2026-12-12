import { afterEach, describe, expect, it, vi } from 'vitest';

import * as serverConfigStore from '@/store/serverConfig';

import { resolveGatewayModeEnabled } from './gatewayMode';

const mockServerConfig = (serverConfig?: {
  agentGatewayUrl?: string;
  enableGatewayMode?: boolean;
}) =>
  vi
    .spyOn(serverConfigStore, 'getServerConfigStoreState')
    .mockReturnValue({ serverConfig } as ReturnType<
      typeof serverConfigStore.getServerConfigStoreState
    >);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveGatewayModeEnabled', () => {
  it.each([
    [undefined, false],
    [{ enableGatewayMode: true }, false],
    [{ agentGatewayUrl: 'wss://gw', enableGatewayMode: false }, false],
    [{ agentGatewayUrl: 'wss://gw', enableGatewayMode: true }, true],
  ] as const)('uses deployment configuration %j to resolve %s', (config, expected) => {
    mockServerConfig(config);
    expect(resolveGatewayModeEnabled()).toBe(expected);
  });
});
