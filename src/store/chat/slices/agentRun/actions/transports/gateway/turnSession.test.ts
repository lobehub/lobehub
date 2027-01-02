import { type AgentStreamEvent, isSessionTerminalEvent } from '@lobechat/agent-gateway-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatStore } from '@/store/chat/store';

import type { ConnectGatewayParams } from './gatewayConnection';
import { createTurnSession } from './turnSession';

vi.mock('@/services/goAgentRuntime', () => ({ createTurnClient: () => ({ timing: vi.fn() }) }));

const operationId = 'op_1798459200000_agt_a_tpc_a_go_0123456789abcdef';
const emit = vi.fn<(event: AgentStreamEvent) => void>();
const session = (extra: Partial<ConnectGatewayParams> = {}) =>
  createTurnSession(
    () => ({ operations: {} }) as unknown as ChatStore,
    { gatewayUrl: 'https://gateway', operationId, token: '', topicId: 'topic', ...extra },
    emit,
    vi.fn(),
  );
const execute = {
  data: { callId: `${operationId}:0:a:1` },
  operationId,
  stepIndex: 0,
  timestamp: 1,
  type: 'llm_execute',
} as AgentStreamEvent;

beforeEach(() => emit.mockReset());

describe('a model that only a device of the user reaches', () => {
  it('is called by any window of the user, but by nobody who only watches', () => {
    session({ executor: false }).accept(execute);
    expect(emit).toHaveBeenCalledExactlyOnceWith(execute);
    session({ observer: true }).accept(execute);
    expect(emit).toHaveBeenCalledOnce();
  });

  it('has the message show that the turn waits, without an end of the stream', () => {
    session().onClientWait!();
    const [[event]] = emit.mock.calls;
    expect(event).toMatchObject({ operationId, type: 'error' });
    expect(isSessionTerminalEvent(event)).toBe(false);
  });
});
