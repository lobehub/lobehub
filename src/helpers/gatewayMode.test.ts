import { afterEach, describe, expect, it, vi } from 'vitest';

import * as serverConfigStore from '@/store/serverConfig';

import {
  canConfigureHarness,
  operationGatewayUrl,
  resolveGatewayModeEnabled,
  routesThroughGo,
} from './gatewayMode';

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

  it('limits who can edit the setting independently of execution', () => {
    expect(canConfigureHarness(config, 'agent-1')).toBe(true);
    expect(canConfigureHarness(config, 'agent-2')).toBe(false);
    expect(canConfigureHarness(undefined, 'agent-1')).toBe(false);
  });

  it('uses the agent default only for new topics', () => {
    expect(routesThroughGo(null, undefined, undefined)).toBe(false);
    expect(routesThroughGo(null, undefined, 'go-v1')).toBe(true);
    expect(routesThroughGo('old', undefined, 'go-v1')).toBe(false);
    expect(routesThroughGo('old', 'legacy', 'go-v1')).toBe(false);
  });

  it('a topic binding survives rollout changes and endpoint removal', () => {
    expect(routesThroughGo('bound', 'go-v1', 'legacy')).toBe(true);
    expect(routesThroughGo('bound', 'go-v1', undefined)).toBe(true);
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
