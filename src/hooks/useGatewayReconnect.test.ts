import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { MemoryRouter } from 'react-router';
import { SWRConfig } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatStore } from '@/store/chat';

import { useGatewayReconnect } from './useGatewayReconnect';

const server = vi.hoisted(() => ({ serverConfig: {} as Record<string, unknown> }));
vi.mock('@/store/serverConfig', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useServerConfigStore: (selector: (state: typeof server) => unknown) => selector(server),
}));

const agentGatewayUrl = 'https://gateway.example';
const goAgentGatewayUrl = 'https://go.example';
const legacyRun = { assistantMessageId: 'reply', operationId: 'op_1' };
const goRun = {
  assistantMessageId: 'reply',
  engine: 'go-v1' as const,
  operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
};

const wrapper = ({ children }: PropsWithChildren) =>
  createElement(
    MemoryRouter,
    null,
    createElement(SWRConfig, { children, value: { provider: () => new Map() } }),
  );
const reconnect = vi.fn();
const open = async (
  serverConfig: Record<string, unknown>,
  run: typeof legacyRun | typeof goRun,
  agentShareId?: string,
) => {
  server.serverConfig = serverConfig;
  renderHook(() => useGatewayReconnect('topic', run, 'agent', agentShareId), { wrapper });
  await new Promise((resolve) => setTimeout(resolve, 10));
};

describe('useGatewayReconnect', () => {
  beforeEach(() => {
    reconnect.mockReset().mockResolvedValue(undefined);
    useChatStore.setState({ reconnectToGatewayOperation: reconnect });
  });

  it('follows a run without an engine over the gateway of the previous one', async () => {
    await open({ agentGatewayUrl }, legacyRun);
    await waitFor(() => expect(reconnect).toHaveBeenCalledOnce());
    expect(reconnect.mock.calls[0][0]).toMatchObject({ operationId: 'op_1', topicId: 'topic' });
    expect(reconnect.mock.calls[0][0].engine).toBeUndefined();
  });

  it('asks nothing without a gateway', async () => {
    await open({}, legacyRun);
    await open({ goAgentGatewayUrl }, legacyRun);
    expect(reconnect).not.toHaveBeenCalled();
  });

  it.each([undefined, 'share-1'])(
    'leaves a run of Go alone where Go is not deployed (share: %s)',
    async (agentShareId) => {
      await open({ agentGatewayUrl }, goRun, agentShareId);
      expect(reconnect).not.toHaveBeenCalled();
    },
  );

  it('follows a run of Go where it is', async () => {
    await open({ goAgentGatewayUrl }, goRun);
    await waitFor(() => expect(reconnect).toHaveBeenCalledOnce());
  });
});
