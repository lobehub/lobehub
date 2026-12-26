import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useChatStore } from '@/store/chat';
import { useUserStore } from '@/store/user';

import { useGatewayMuxWarmup } from './useGatewayMuxWarmup';

const server = vi.hoisted(() => ({ serverConfig: {} as Record<string, unknown> }));
vi.mock('@/store/serverConfig', () => ({
  useServerConfigStore: (selector: (state: typeof server) => unknown) => selector(server),
}));

const enter = (serverConfig: Record<string, unknown>, isSignedIn = true) => {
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
    const calls = enter({
      agentGatewayProtocol: 2,
      goAgentGatewayAgentIds: ['agt-1'],
      goAgentGatewayUrl,
    });
    expect(calls).toEqual([[], ['go-v1']]);
  });

  it('dials Go without a legacy gateway of protocol v2', () => {
    const calls = enter({ goAgentGatewayAgentIds: ['agt-1'], goAgentGatewayUrl });
    expect(calls).toEqual([['go-v1']]);
  });

  it('leaves Go alone for a user without agents on it, and everything before sign-in', () => {
    const config = { agentGatewayProtocol: 2, goAgentGatewayAgentIds: [], goAgentGatewayUrl };
    expect(enter(config)).toEqual([[]]);
    expect(enter({ ...config, goAgentGatewayAgentIds: ['agt-1'] }, false)).toEqual([]);
  });
});
