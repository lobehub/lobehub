import { afterEach, describe, expect, it, vi } from 'vitest';

import * as serverConfigStore from '@/store/serverConfig';

import { operationGatewayUrl, resolveGatewayModeEnabled, routesThroughGo } from './gatewayMode';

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

describe('Go execution routing', () => {
  const config = {
    agentGatewayUrl: 'https://legacy.example',
    goAgentGatewayAgentIds: ['agent-1'],
    goAgentGatewayUrl: 'https://go.example',
  };

  it('uses the rollout for new topics only', () => {
    expect(routesThroughGo(config, 'agent-1', null, undefined)).toBe(true);
    expect(routesThroughGo(config, 'agent-2', null, undefined)).toBe(false);
    expect(routesThroughGo(config, 'agent-1', 'old', undefined)).toBe(false);
    expect(routesThroughGo(config, 'agent-1', 'old', 'legacy')).toBe(false);
  });

  it('a topic binding survives rollout changes and endpoint removal', () => {
    expect(routesThroughGo(config, 'agent-2', 'bound', 'go-v1')).toBe(true);
    expect(routesThroughGo(undefined, 'agent-2', 'bound', 'go-v1')).toBe(true);
  });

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
