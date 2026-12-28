import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { useUserStore } from '@/store/user';

import { useGatewayMuxWarmup } from './useGatewayMuxWarmup';

const server = vi.hoisted(() => ({ serverConfig: {} as Record<string, unknown> }));
vi.mock('@/store/serverConfig', () => ({
  useServerConfigStore: (selector: (state: typeof server) => unknown) => selector(server),
}));

const onGo = { 'agt-1': { chatConfig: { newTopicHarness: 'go-v1' as const } } };
const enter = (
  serverConfig: Record<string, unknown>,
  { agentMap = {}, isSignedIn = true }: { agentMap?: Partial<typeof onGo>; isSignedIn?: boolean },
) => {
  cleanup();
  useAgentStore.setState({ agentMap });
  const warmupGatewayMux = vi.fn();
  useChatStore.setState({ warmupGatewayMux });
  server.serverConfig = serverConfig;
  useUserStore.setState({ isSignedIn, isUserStateInit: true });
  renderHook(() => useGatewayMuxWarmup());
  return warmupGatewayMux.mock.calls;
};

describe('useGatewayMuxWarmup', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const goAgentGatewayUrl = 'https://go-gateway.example.com';

  it('dials both gateways for a user with agents on Go', () => {
    const calls = enter({ agentGatewayProtocol: 2, goAgentGatewayUrl }, { agentMap: onGo });
    expect(calls).toEqual([[], ['go-v1']]);
  });

  it('dials Go without a legacy gateway of protocol v2', () => {
    const calls = enter({ goAgentGatewayUrl }, { agentMap: onGo });
    expect(calls).toEqual([['go-v1']]);
  });

  it('leaves Go alone for a user without agents on it, and everything before sign-in', () => {
    const config = { agentGatewayProtocol: 2, goAgentGatewayUrl };
    expect(enter(config, {})).toEqual([[]]);
    expect(enter(config, { agentMap: onGo, isSignedIn: false })).toEqual([]);
    expect(enter({ agentGatewayProtocol: 2 }, { agentMap: onGo })).toEqual([[]]);
  });
});
