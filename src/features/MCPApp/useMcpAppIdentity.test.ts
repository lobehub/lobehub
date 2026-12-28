import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { useChatStore } from '@/store/chat';

import { useMcpAppInvocationSource } from './useMcpAppIdentity';

const initialChatState = useChatStore.getState();

afterEach(() => {
  useChatStore.setState(initialChatState, true);
});

const assistant = {
  id: 'assistant-1',
  metadata: { operationId: 'op_browser_local' },
  role: 'assistant',
};
const toolMessage = {
  id: 'tool-1',
  parentId: assistant.id,
  pluginState: {},
  role: 'tool',
  tool_call_id: 'call_1',
};
const seed = ({
  operations = {},
  operationId = 'op_browser_local',
  pluginState = {},
}: {
  operations?: object;
  operationId?: string;
  pluginState?: object;
}) => {
  useChatStore.setState({
    dbMessagesMap: {
      test: [
        { ...assistant, metadata: { operationId } },
        { ...toolMessage, pluginState },
      ],
    },
    operations,
  } as never);
};

describe('useMcpAppInvocationSource', () => {
  it('uses the durable client MCP anchor persisted on the rendering tool row', () => {
    seed({ pluginState: { mcpInvocationOperationId: 'mcp_client_durable' } });

    const { result } = renderHook(() => useMcpAppInvocationSource('tool-1', 'call_1'));

    expect(result.current).toEqual({
      assistantMessageId: 'assistant-1',
      operationId: 'mcp_client_durable',
      toolCallId: 'call_1',
    });
  });

  it('falls back to the in-memory client step binding for rows written before persistence', () => {
    seed({
      operations: {
        op_browser_local: {
          metadata: {
            mcpClientSteps: { 'tool-1': { operationId: 'mcp_client_memory' } },
          },
        },
      },
    });

    const { result } = renderHook(() => useMcpAppInvocationSource('tool-1', 'call_1'));

    expect(result.current?.operationId).toBe('mcp_client_memory');
  });

  it('omits the invocation source for unresolved browser-local operations', () => {
    seed({});

    const { result } = renderHook(() => useMcpAppInvocationSource('tool-1', 'call_1'));

    expect(result.current).toBeUndefined();
  });

  it('keeps the id of a turn of the Go engine, whose rows say nothing else', () => {
    const operationId = `op_1798459200000_agt_a_tpc_b_go_${'a'.repeat(32)}`;
    seed({ operationId });

    const { result } = renderHook(() => useMcpAppInvocationSource('tool-1', 'call_1'));

    expect(result.current?.operationId).toBe(operationId);
  });

  it('keeps the server operation id for server-runtime rows', () => {
    seed({ operationId: 'server-operation-id' });

    const { result } = renderHook(() => useMcpAppInvocationSource('tool-1', 'call_1'));

    expect(result.current?.operationId).toBe('server-operation-id');
  });

  it('uses the server operation mapped from a local gateway operation', () => {
    seed({
      operations: {
        op_browser_local: { metadata: { serverOperationId: 'op_1795998975683_server' } },
      },
    });

    const { result } = renderHook(() => useMcpAppInvocationSource('tool-1', 'call_1'));

    expect(result.current?.operationId).toBe('op_1795998975683_server');
  });
});
