import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getTopicsStatus,
  realtimeHub,
  subscribeRealtimeTopic,
  subscribeTopicsStatus,
} from '@/libs/realtime';
import { cacheScope, createReplicaState } from '@/libs/replica';
import { setReplicaLivePort } from '@/libs/replica/live';
import { useClientDataSWR } from '@/libs/swr';
import { useAgentGroupStore } from '@/store/agentGroup';
import { useChatStore } from '@/store/chat/store';

import { TASK_STATUS_POLL_INTERVAL } from '../groupOrchestration';

vi.mock('@/libs/swr', () => ({
  useClientDataSWR: vi.fn(),
}));

// Test Constants
const TEST_IDS = {
  GROUP_ID: 'test-group-id',
  SUPERVISOR_AGENT_ID: 'test-supervisor-agent-id',
  TOPIC_ID: 'test-topic-id',
  OPERATION_ID: 'test-operation-id',
} as const;

// Helper to reset test environment
const resetTestEnvironment = () => {
  vi.clearAllMocks();
  useChatStore.setState(
    {
      activeAgentId: TEST_IDS.SUPERVISOR_AGENT_ID,
      activeGroupId: TEST_IDS.GROUP_ID,
      activeTopicId: TEST_IDS.TOPIC_ID,
      messagesMap: {},
      dbMessagesMap: {},
      operations: {},
      messageOperationMap: {},
    },
    false,
  );
};

describe('groupOrchestration actions', () => {
  beforeEach(() => {
    resetTestEnvironment();

    // Setup default mocks for store methods
    act(() => {
      useChatStore.setState({
        startOperation: vi.fn().mockReturnValue({
          operationId: TEST_IDS.OPERATION_ID,
          abortController: new AbortController(),
        }),
        completeOperation: vi.fn(),
        failOperation: vi.fn(),
      });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('internal_execGroupOrchestration', () => {
    it('should create operation with scope: group in context', async () => {
      const { result } = renderHook(() => useChatStore());

      // Spy on startOperation to verify it's called with correct context
      const startOperationSpy = vi.spyOn(result.current, 'startOperation');

      // Call internal_execGroupOrchestration - it will fail after startOperation
      // because the runtime needs more setup, but we only care about the startOperation call
      try {
        await act(async () => {
          await result.current.internal_execGroupOrchestration({
            groupId: TEST_IDS.GROUP_ID,
            supervisorAgentId: TEST_IDS.SUPERVISOR_AGENT_ID,
            topicId: TEST_IDS.TOPIC_ID,
            initialResult: {
              type: 'supervisor_decided',
              payload: {
                decision: 'finish',
                params: {},
                skipCallSupervisor: true,
              },
            },
          });
        });
      } catch {
        // Expected to fail after startOperation due to runtime dependencies
      }

      // Verify startOperation was called with scope: 'group' in context
      // This is the key assertion - ensures supervisor messages have correct scope
      // after broadcast completes and call_supervisor is invoked
      expect(startOperationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'execAgentRuntime',
          context: expect.objectContaining({
            groupId: TEST_IDS.GROUP_ID,
            topicId: TEST_IDS.TOPIC_ID,
            agentId: TEST_IDS.SUPERVISOR_AGENT_ID,
            scope: 'group',
          }),
          label: expect.stringContaining('Group Orchestration'),
        }),
      );
    });
  });

  describe('useEnablePollingTaskStatus', () => {
    const swrOptions = () =>
      vi.mocked(useClientDataSWR).mock.calls.at(-1)?.[2] as { refreshInterval?: number };

    beforeEach(() => {
      vi.spyOn(cacheScope, 'use').mockReturnValue(cacheScope.get());
      useChatStore.setState({
        subAgentTaskStatusMap: {},
        subAgentTaskStatusReplica: createReplicaState(),
      });
      vi.mocked(useClientDataSWR).mockReturnValue({ isValidating: false, mutate: vi.fn() } as any);
    });

    it('polls a processing task at the fallback interval while push is off', () => {
      renderHook(() =>
        useChatStore.getState().useEnablePollingTaskStatus('thread-1', 'message-1', true),
      );
      expect(swrOptions().refreshInterval).toBe(TASK_STATUS_POLL_INTERVAL);
    });

    it('keeps the 5s read of a processing task while push is live: its progress sends no notice', () => {
      setReplicaLivePort({
        getStatus: () => 'live',
        subscribe: () => () => {},
        subscribeStatus: () => () => {},
      });
      try {
        renderHook(() =>
          useChatStore.getState().useEnablePollingTaskStatus('thread-1', 'message-1', true),
        );
        expect(swrOptions().refreshInterval).toBe(TASK_STATUS_POLL_INTERVAL);
      } finally {
        setReplicaLivePort({
          getStatus: getTopicsStatus,
          subscribe: subscribeRealtimeTopic,
          subscribeStatus: subscribeTopicsStatus,
        });
      }
    });

    it("re-reads a processing task on a run notice in the card's topic", () => {
      const subscribe = vi.spyOn(realtimeHub, 'subscribe');
      const swrMutate = vi.fn();
      vi.mocked(useClientDataSWR).mockReturnValue({
        isValidating: false,
        mutate: swrMutate,
      } as any);
      renderHook(() =>
        useChatStore.getState().useEnablePollingTaskStatus('thread-1', 'message-1', true),
      );

      const listening = subscribe.mock.calls.find(([topic]) => topic.kind === 'operation');
      expect(listening?.[0]).toEqual({ kind: 'operation', topicId: TEST_IDS.TOPIC_ID });
      listening![1]({ kind: 'resync' });
      expect(swrMutate).toHaveBeenCalled();
    });

    it('stops polling and listening once the task is terminal', () => {
      const subscribe = vi.spyOn(realtimeHub, 'subscribe');
      useChatStore.setState({
        subAgentTaskStatusMap: { 'thread-1': { status: 'completed' } as any },
      });
      const { result } = renderHook(() =>
        useChatStore.getState().useEnablePollingTaskStatus('thread-1', 'message-1', true),
      );

      expect(swrOptions().refreshInterval).toBe(0);
      expect(subscribe.mock.calls.some(([topic]) => topic.kind === 'operation')).toBe(false);
      expect(result.current.data).toEqual({ status: 'completed' });
    });

    it('copies the read status onto the task message', () => {
      const dispatch = vi.fn();
      useChatStore.setState({ internal_dispatchMessage: dispatch });
      renderHook(() =>
        useChatStore.getState().useEnablePollingTaskStatus('thread-1', 'message-1', true),
      );
      const onSuccess = (vi.mocked(useClientDataSWR).mock.calls.at(-1)?.[2] as any).onSuccess;
      onSuccess({ messages: [], result: 'done', status: 'completed', taskDetail: { a: 1 } });

      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'message-1', value: { taskDetail: { a: 1 }, tasks: [] } }),
      );
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'message-1', value: { content: 'done' } }),
      );
    });
  });

  describe('triggerBroadcast', () => {
    it('should call internal_execGroupOrchestration with broadcast decision', async () => {
      const { result } = renderHook(() => useChatStore());

      const internal_execGroupOrchestrationSpy = vi.fn().mockResolvedValue({ status: 'done' });
      act(() => {
        useChatStore.setState({
          internal_execGroupOrchestration: internal_execGroupOrchestrationSpy,
        });
      });

      await act(async () => {
        await result.current.triggerBroadcast({
          supervisorAgentId: TEST_IDS.SUPERVISOR_AGENT_ID,
          agentIds: ['agent-1', 'agent-2'],
          instruction: 'Test instruction',
          skipCallSupervisor: false,
          toolMessageId: 'tool-msg-id',
        });
      });

      expect(internal_execGroupOrchestrationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: TEST_IDS.GROUP_ID,
          supervisorAgentId: TEST_IDS.SUPERVISOR_AGENT_ID,
          topicId: TEST_IDS.TOPIC_ID,
          initialResult: expect.objectContaining({
            type: 'supervisor_decided',
            payload: expect.objectContaining({
              decision: 'broadcast',
              params: expect.objectContaining({
                agentIds: ['agent-1', 'agent-2'],
                instruction: 'Test instruction',
                toolMessageId: 'tool-msg-id',
              }),
              skipCallSupervisor: false,
            }),
          }),
        }),
      );
    });
  });

  describe('triggerSpeak', () => {
    it('should call internal_execGroupOrchestration with speak decision', async () => {
      const { result } = renderHook(() => useChatStore());

      const internal_execGroupOrchestrationSpy = vi.fn().mockResolvedValue({ status: 'done' });
      act(() => {
        useChatStore.setState({
          internal_execGroupOrchestration: internal_execGroupOrchestrationSpy,
        });
      });

      await act(async () => {
        await result.current.triggerSpeak({
          supervisorAgentId: TEST_IDS.SUPERVISOR_AGENT_ID,
          agentId: 'target-agent-id',
          instruction: 'Test instruction',
          skipCallSupervisor: true,
        });
      });

      expect(internal_execGroupOrchestrationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: TEST_IDS.GROUP_ID,
          supervisorAgentId: TEST_IDS.SUPERVISOR_AGENT_ID,
          initialResult: expect.objectContaining({
            type: 'supervisor_decided',
            payload: expect.objectContaining({
              decision: 'speak',
              params: expect.objectContaining({
                agentId: 'target-agent-id',
                instruction: 'Test instruction',
              }),
              skipCallSupervisor: true,
            }),
          }),
        }),
      );
    });
  });

  describe('triggerDelegate', () => {
    it('should call internal_execGroupOrchestration with delegate decision', async () => {
      const { result } = renderHook(() => useChatStore());

      const internal_execGroupOrchestrationSpy = vi.fn().mockResolvedValue({ status: 'done' });
      act(() => {
        useChatStore.setState({
          internal_execGroupOrchestration: internal_execGroupOrchestrationSpy,
        });
      });

      await act(async () => {
        await result.current.triggerDelegate({
          supervisorAgentId: TEST_IDS.SUPERVISOR_AGENT_ID,
          agentId: 'delegate-agent-id',
          reason: 'Test reason',
        });
      });

      expect(internal_execGroupOrchestrationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: TEST_IDS.GROUP_ID,
          supervisorAgentId: TEST_IDS.SUPERVISOR_AGENT_ID,
          initialResult: expect.objectContaining({
            type: 'supervisor_decided',
            payload: expect.objectContaining({
              decision: 'delegate',
              params: expect.objectContaining({
                agentId: 'delegate-agent-id',
                reason: 'Test reason',
              }),
              skipCallSupervisor: false,
            }),
          }),
        }),
      );
    });
  });

  describe('#resolveGroupId fallback (chat store has no active group)', () => {
    afterEach(() => {
      useAgentGroupStore.setState({ activeGroupId: undefined, groupMap: {} }, false);
    });

    it('resolves the group from this run’s supervisor', async () => {
      // Chat store active group is cleared (e.g. left the group route in a popup)…
      useChatStore.setState({ activeGroupId: undefined }, false);
      // …but the group is still known via its supervisor.
      useAgentGroupStore.setState(
        {
          activeGroupId: undefined,
          groupMap: {
            [TEST_IDS.GROUP_ID]: {
              agents: [],
              id: TEST_IDS.GROUP_ID,
              supervisorAgentId: TEST_IDS.SUPERVISOR_AGENT_ID,
            } as any,
          },
        },
        false,
      );

      const { result } = renderHook(() => useChatStore());
      const internal_execGroupOrchestrationSpy = vi.fn().mockResolvedValue({ status: 'done' });
      act(() => {
        useChatStore.setState({
          internal_execGroupOrchestration: internal_execGroupOrchestrationSpy,
        });
      });

      await act(async () => {
        await result.current.triggerSpeak({
          agentId: 'target-agent-id',
          instruction: 'hi',
          skipCallSupervisor: false,
          supervisorAgentId: TEST_IDS.SUPERVISOR_AGENT_ID,
        });
      });

      expect(internal_execGroupOrchestrationSpy).toHaveBeenCalledWith(
        expect.objectContaining({ groupId: TEST_IDS.GROUP_ID }),
      );
    });

    it('skips instead of running against a stale popup group from a different supervisor', async () => {
      useChatStore.setState({ activeGroupId: undefined }, false);
      // A stale popup group lingers in the agentGroup store, but it is NOT this
      // run’s supervisor — the trigger must skip, not run against it.
      useAgentGroupStore.setState(
        {
          activeGroupId: 'stale-popup-group',
          groupMap: {
            'stale-popup-group': {
              agents: [],
              id: 'stale-popup-group',
              supervisorAgentId: 'some-other-supervisor',
            } as any,
          },
        },
        false,
      );

      const { result } = renderHook(() => useChatStore());
      const internal_execGroupOrchestrationSpy = vi.fn().mockResolvedValue({ status: 'done' });
      act(() => {
        useChatStore.setState({
          internal_execGroupOrchestration: internal_execGroupOrchestrationSpy,
        });
      });

      await act(async () => {
        await result.current.triggerSpeak({
          agentId: 'target-agent-id',
          instruction: 'hi',
          skipCallSupervisor: false,
          supervisorAgentId: TEST_IDS.SUPERVISOR_AGENT_ID,
        });
      });

      expect(internal_execGroupOrchestrationSpy).not.toHaveBeenCalled();
    });
  });
});
