import type { ConversationContext } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { shareChatService } from '@/services/shareChat';

import { useChatStore } from '../../../../store';
import { messageMapKey } from '../../../../utils/messageMapKey';
import { createMockMessage } from '../__tests__/fixtures';
import { resetTestEnvironment } from '../__tests__/helpers';

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    aiAgent: {
      processHumanIntervention: { mutate: vi.fn().mockResolvedValue({ success: true }) },
      resolveAgentInterventionBySource: {
        mutate: vi.fn().mockResolvedValue({
          contractVersion: 2,
          status: 'unavailable',
          success: false,
        }),
      },
      stopPendingApproval: { mutate: vi.fn().mockResolvedValue({ success: true }) },
      submitHeteroIntervention: { mutate: vi.fn().mockResolvedValue({ success: true }) },
    },
  },
}));

// The share visitor's mirror of the owner endpoints, a business slot this build leaves empty.
vi.mock('@/services/shareChat', () => ({
  shareChatService: {
    resolveInterventionBySource: vi.fn(),
    stopPendingApproval: vi.fn(),
  },
}));

vi.mock('@/utils/localStorage', () => {
  class AsyncLocalStorage<State> {
    getFromLocalStorageSync(): State {
      return {} as State;
    }

    async getFromLocalStorage(): Promise<State> {
      return {} as State;
    }

    async saveToLocalStorage(): Promise<void> {
      return undefined;
    }
  }

  return { AsyncLocalStorage };
});

beforeEach(() => {
  resetTestEnvironment();
  useChatStore.setState({ updateTopicStatus: vi.fn().mockResolvedValue(undefined) });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const agentId = 'shared-agent';
const topicId = 'visitor-topic';
const context: ConversationContext = {
  agentId,
  agentShareId: 'share-1',
  scope: 'main',
  topicId,
};
const chatKey = messageMapKey(context);

const seedShareCard = () => {
  const toolMessage = createMockMessage({
    id: 'tool-msg-share',
    pluginIntervention: {
      batchId: 'batch-share',
      operationId: 'operation-share',
      status: 'pending',
    },
    role: 'tool',
    tool_call_id: 'call-share',
  } as any);
  act(() => {
    useChatStore.setState({
      dbMessagesMap: { [chatKey]: [toolMessage] },
      messagesMap: { [chatKey]: [toolMessage] },
    });
  });
};

describe('a visitor of a shared agent decides on a run of the Go engine', () => {
  it.each([
    ['approve', (s: any) => s.approveToolCalling('tool-msg-share', '', context)],
    ['approve all', (s: any) => s.approveAllToolCalls(['tool-msg-share'], context)],
    ['reject', (s: any) => s.rejectToolCalling('tool-msg-share', 'no', context)],
    ['reject and go on', (s: any) => s.rejectAndContinueToolCalling('tool-msg-share', '', context)],
    ['answer', (s: any) => s.submitToolInteraction('tool-msg-share', { Color: 'Blue' }, context)],
    ['skip', (s: any) => s.skipToolInteraction('tool-msg-share', undefined, context)],
  ])('keeps a go-v1 run on screen after the visitor decides (%s)', async (_label, decide) => {
    const { result } = renderHook(() => useChatStore());
    seedShareCard();
    vi.mocked(shareChatService.resolveInterventionBySource).mockResolvedValue({
      handled: true,
      state: 'claimed',
    } as any);
    const executeGatewayAgentSpy = vi
      .spyOn(result.current, 'executeGatewayAgent')
      .mockResolvedValue({} as any);
    const start = (serverOperationId: string) =>
      result.current.startOperation({
        context: { ...context, threadId: null },
        metadata: { serverOperationId },
        type: 'execServerAgentRuntime',
      }).operationId;
    let going!: string;
    let paused!: string;
    act(() => {
      going = start('op_1798459200000_agt_a_tpc_1_go_0123456789abcdef');
      paused = start('op_1');
    });

    await act(() => decide(result.current));

    // The engine goes on under the same operation. A run of the previous
    // engine ends when it pauses and is replaced by the resumed one.
    const { operations } = useChatStore.getState();
    expect(operations[going].status).toBe('running');
    expect(operations[paused].status).toBe('completed');
    expect(executeGatewayAgentSpy).not.toHaveBeenCalled();
  });
});
