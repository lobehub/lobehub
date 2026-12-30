import { afterEach, describe, expect, it, vi } from 'vitest';

import * as serverConfigStore from '@/store/serverConfig';

import { operationGatewayUrl, resolveGatewayModeEnabled } from './gatewayMode';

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

describe('operationGatewayUrl', () => {
  const config = {
    agentGatewayUrl: 'https://legacy.example',
    goAgentGatewayUrl: 'https://go.example',
  };

  it('never falls back to a different gateway', () => {
    expect(operationGatewayUrl(config)).toBe(config.agentGatewayUrl);
    expect(operationGatewayUrl(config, 'legacy')).toBe(config.agentGatewayUrl);
    expect(operationGatewayUrl(config, 'go-v1')).toBe(config.goAgentGatewayUrl);
    expect(
      operationGatewayUrl({ agentGatewayUrl: config.agentGatewayUrl }, 'go-v1'),
    ).toBeUndefined();
    expect(operationGatewayUrl({ goAgentGatewayUrl: config.goAgentGatewayUrl })).toBeUndefined();
  });
});
