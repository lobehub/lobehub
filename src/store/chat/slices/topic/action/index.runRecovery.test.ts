import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { aiAgentService } from '@/services/aiAgent';
import { topicService } from '@/services/topic';
import { operationSelectors } from '@/store/chat/slices/operation/selectors';
import type { TOPIC_VISIBLY_RUNNING_OPERATION_TYPES } from '@/store/chat/slices/operation/types';
import { SETTLEABLE_TOPIC_RUN_OPERATION_TYPES } from '@/store/chat/slices/operation/types';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import type { ChatTopic } from '@/types/topic';

import { useChatStore } from '../../../store';
import { setupTopicActions, singleTopicPage } from './testSetup';

vi.mock('@lobehub/ui', async (importOriginal) =>
  (await import('./testUtils')).mockUi(importOriginal),
);
vi.mock('@/libs/swr', async () => (await import('./testUtils')).mockScopedSwr());
vi.mock('swr', async () => (await import('./testUtils')).mockSwr());
vi.mock('@/services/topic', async () => (await import('./testUtils')).mockTopics());
vi.mock('@/services/message', async () => (await import('./testUtils')).mockMessages());
vi.mock('i18next', async () => (await import('./testUtils')).mockI18n());

setupTopicActions();

describe('topic action', () => {
  describe('cleanupStaleRunningTopics', () => {
    it('should mark stale running topics active when no alive operation exists', async () => {
      const { result } = renderHook(() => useChatStore());
      const agentId = 'agent-1';
      const topicId = 'topic-1';
      const key = topicMapKey({ agentId });
      const topic = {
        agentId,
        createdAt: Date.now() - 3 * 60 * 60 * 1000,
        id: topicId,
        metadata: {
          runningOperation: {
            assistantMessageId: 'assistant-1',
            operationId: 'server-op-1',
          },
        },
        sessionId: agentId,
        status: 'running',
        title: 'Stale running topic',
        updatedAt: Date.now() - 3 * 60 * 60 * 1000,
      } as ChatTopic & { agentId: string };

      vi.spyOn(topicService, 'queryTopics').mockResolvedValue([topic]);
      const updateTopicMock = vi.spyOn(topicService, 'updateTopic').mockResolvedValue([]);
      const updateTopicMetadataMock = vi
        .spyOn(topicService, 'updateTopicMetadata')
        .mockResolvedValue([]);

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          messageOperationMap: {},
          operations: {},
          operationsByContext: {},
          operationsByMessage: {},
          topicDataMap: {
            [key]: singleTopicPage(topic),
          },
        });
      });

      let cleaned = 0;
      await act(async () => {
        cleaned = await result.current.cleanupStaleRunningTopics();
      });

      expect(cleaned).toBe(1);
      expect(topicService.queryTopics).toHaveBeenCalledWith({
        pageSize: 500,
        statuses: ['running'],
      });
      expect(updateTopicMock).toHaveBeenCalledWith(topicId, { status: 'active' });
      expect(updateTopicMetadataMock).toHaveBeenCalledWith(topicId, {
        runningOperation: null,
      });
      expect(updateTopicMetadataMock.mock.invocationCallOrder[0]).toBeLessThan(
        updateTopicMock.mock.invocationCallOrder[0],
      );
      expect(useChatStore.getState().topicDataMap[key].items[0]).toMatchObject({
        metadata: { runningOperation: null },
        status: 'active',
      });
    });

    it('should patch group main topic scope when stale group rows include supervisor agent id', async () => {
      const { result } = renderHook(() => useChatStore());
      const agentId = 'supervisor-agent';
      const groupId = 'group-1';
      const topicId = 'topic-1';
      const groupKey = topicMapKey({ groupId });
      const groupAgentKey = topicMapKey({ agentId, groupId });
      const topic = {
        agentId,
        createdAt: Date.now() - 3 * 60 * 60 * 1000,
        groupId,
        id: topicId,
        metadata: {
          runningOperation: {
            assistantMessageId: 'assistant-1',
            operationId: 'server-op-1',
          },
        },
        sessionId: agentId,
        status: 'running',
        title: 'Stale group topic',
        updatedAt: Date.now() - 3 * 60 * 60 * 1000,
      } as ChatTopic & { agentId: string; groupId: string };

      vi.spyOn(topicService, 'queryTopics').mockResolvedValue([topic]);
      vi.spyOn(topicService, 'updateTopic').mockResolvedValue([]);
      vi.spyOn(topicService, 'updateTopicMetadata').mockResolvedValue([]);

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          activeGroupId: groupId,
          messageOperationMap: {},
          operations: {},
          operationsByContext: {},
          operationsByMessage: {},
          topicDataMap: {
            [groupKey]: singleTopicPage(topic),
          },
        });
      });

      let cleaned = 0;
      await act(async () => {
        cleaned = await result.current.cleanupStaleRunningTopics();
      });

      expect(cleaned).toBe(1);
      expect(useChatStore.getState().topicDataMap[groupKey].items[0]).toMatchObject({
        metadata: { runningOperation: null },
        status: 'active',
      });
      expect(useChatStore.getState().topicDataMap[groupAgentKey]).toBeUndefined();
    });

    it('should not mark stale topics active when runningOperation metadata cleanup fails', async () => {
      const { result } = renderHook(() => useChatStore());
      const agentId = 'agent-1';
      const topicId = 'topic-1';
      const key = topicMapKey({ agentId });
      const runningOperation = {
        assistantMessageId: 'assistant-1',
        operationId: 'server-op-1',
      };
      const topic = {
        agentId,
        createdAt: Date.now() - 3 * 60 * 60 * 1000,
        id: topicId,
        metadata: { runningOperation },
        sessionId: agentId,
        status: 'running',
        title: 'Stale running topic',
        updatedAt: Date.now() - 3 * 60 * 60 * 1000,
      } as ChatTopic & { agentId: string };

      vi.spyOn(topicService, 'queryTopics').mockResolvedValue([topic]);
      const updateTopicMock = vi.spyOn(topicService, 'updateTopic').mockResolvedValue([]);
      const updateTopicMetadataMock = vi
        .spyOn(topicService, 'updateTopicMetadata')
        .mockRejectedValue(new Error('metadata persist failed'));
      vi.spyOn(console, 'error').mockImplementation(() => {});

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          messageOperationMap: {},
          operations: {},
          operationsByContext: {},
          operationsByMessage: {},
          topicDataMap: {
            [key]: singleTopicPage(topic),
          },
        });
      });

      let cleaned = 0;
      await act(async () => {
        cleaned = await result.current.cleanupStaleRunningTopics();
      });

      expect(cleaned).toBe(0);
      expect(updateTopicMetadataMock).toHaveBeenCalledWith(topicId, { runningOperation: null });
      expect(updateTopicMock).not.toHaveBeenCalled();
      expect(useChatStore.getState().topicDataMap[key].items[0]).toMatchObject({
        metadata: { runningOperation },
        status: 'running',
      });
    });

    it('should keep stale running topics when an alive operation exists', async () => {
      const { result } = renderHook(() => useChatStore());
      const agentId = 'agent-1';
      const topicId = 'topic-1';
      const topic = {
        agentId,
        createdAt: Date.now() - 3 * 60 * 60 * 1000,
        id: topicId,
        sessionId: agentId,
        status: 'running',
        title: 'Still running topic',
        updatedAt: Date.now() - 3 * 60 * 60 * 1000,
      } as ChatTopic & { agentId: string };

      vi.spyOn(topicService, 'queryTopics').mockResolvedValue([topic]);
      vi.spyOn(topicService, 'updateTopic').mockResolvedValue([]);

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          messageOperationMap: {},
          operations: {},
          operationsByContext: {},
          operationsByMessage: {},
        });

        result.current.startOperation({
          context: { agentId, topicId },
          type: 'execHeterogeneousAgent',
        });
      });

      let cleaned = 0;
      await act(async () => {
        cleaned = await result.current.cleanupStaleRunningTopics();
      });

      expect(cleaned).toBe(0);
      expect(topicService.updateTopic).not.toHaveBeenCalledWith(topicId, { status: 'active' });
    });
  });

  // A run whose terminal frame never landed (lost socket, hibernated DO buffer,
  // or an intervention continuation dispatched on a new operation) leaves this
  // tab holding a `running` op while the server has already retired the topic.
  // The row reads that op for BOTH its spinner and its elapsed clock, so it spins
  // and counts over a finished topic forever unless something retires the op.
  describe('settleAllUnbackedTopicRuns', () => {
    const agentId = 'leak-agent';
    const topicId = 'leak-topic';
    const serverOperationId = 'server-op-1';

    /**
     * The client's copy of the row as it looks after the leak: it still claims a
     * live run (`running` + a `runningOperation` marker) long after the server
     * has moved on. Returns the idle row the server would report for the same
     * topic, which is what the sweep must trust.
     */
    const seedLeakedRow = (
      localRow: Partial<{ metadata: unknown; status: string }> = {},
      rowAgentId = agentId,
    ) => {
      const key = topicMapKey({ agentId: rowAgentId });
      const localTopic = {
        agentId: rowAgentId,
        id: topicId,
        metadata: {
          runningOperation: { assistantMessageId: 'assistant-1', operationId: serverOperationId },
        },
        sessionId: rowAgentId,
        status: 'running',
        title: 'Leaked running topic',
        updatedAt: Date.now(),
        ...localRow,
      } as ChatTopic & { agentId: string };

      act(() => {
        useChatStore.setState({
          activeAgentId: rowAgentId,
          messageOperationMap: {},
          operations: {},
          operationsByContext: {},
          operationsByMessage: {},
          topicDataMap: {
            [key]: {
              currentPage: 0,
              hasMore: false,
              items: [localTopic],
              pageSize: 20,
              total: 1,
            },
          },
        });
      });

      return {
        key,
        // The server's answer: no runningOperation, status outside running /
        // waitingForHuman — i.e. the run is over.
        serverRow: {
          agentId: rowAgentId,
          id: topicId,
          metadata: {},
          sessionId: rowAgentId,
          status: 'active',
          title: 'Leaked running topic',
          updatedAt: Date.now(),
        } as unknown as ChatTopic,
      };
    };

    /** The leaked op itself: started, still `running`, old enough to settle. */
    const seedLeakedOp = (
      type: (typeof TOPIC_VISIBLY_RUNNING_OPERATION_TYPES)[number],
      {
        opAgentId = agentId,
        serverId = serverOperationId,
        serverOwned = true,
        threadId,
      }: {
        opAgentId?: string;
        serverId?: string;
        serverOwned?: boolean;
        threadId?: string;
      } = {},
    ) => {
      let operationId = '';
      act(() => {
        operationId = useChatStore.getState().startOperation({
          context: { agentId: opAgentId, threadId, topicId },
          metadata: serverOwned ? { serverOperationId: serverId } : {},
          type,
        }).operationId;
      });

      const operation = useChatStore.getState().operations[operationId];
      useChatStore.setState({
        operations: {
          ...useChatStore.getState().operations,
          [operationId]: {
            ...operation,
            // Past LOCAL_RUN_SETTLE_MIN_AGE_MS, so the dispatch window's guard
            // does not mask the leak.
            metadata: { ...operation.metadata, startTime: Date.now() - 60_000 },
          },
        },
      });

      return operationId;
    };

    // Parametrized over the exact set the sweep is allowed to retire, so a
    // server-backed type that can pin the row while sitting outside the sweep's
    // filter fails here instead of leaking a permanently-spinning row. The
    // interim types are the ones an intervention continuation leaves behind.
    it.each(SETTLEABLE_TOPIC_RUN_OPERATION_TYPES)(
      'retires a leaked %s op once the server reports the run is over',
      async (type) => {
        const { key, serverRow } = seedLeakedRow();
        const operationId = seedLeakedOp(type);
        vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(serverRow);

        const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

        const state = useChatStore.getState();
        expect(settled).toBe(1);
        // The op no longer keeps the sidebar spinner and elapsed clock alive.
        expect(state.operations[operationId].status).toBe('completed');
        expect(operationSelectors.isTopicVisiblyRunning(topicId)(state)).toBe(false);
        // …and the row's own copy is retired with it, marker included.
        expect(state.topicDataMap[key].items[0]).toMatchObject({
          metadata: { runningOperation: null },
          status: 'active',
        });
      },
    );

    it('leaves a genuinely running op alone while the server reports a live run', async () => {
      const { key } = seedLeakedRow();
      const operationId = seedLeakedOp('submitToolInteraction');
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue({
        ...useChatStore.getState().topicDataMap[key].items[0],
      } as ChatTopic);

      const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

      const state = useChatStore.getState();
      expect(settled).toBe(0);
      expect(state.operations[operationId].status).toBe('running');
      expect(operationSelectors.isTopicVisiblyRunning(topicId)(state)).toBe(true);
      expect(state.topicDataMap[key].items[0].status).toBe('running');
    });

    // A Go turn on a thread keeps its marker on the thread, so an idle topic says nothing
    // about it. Losing its last event is noticed by its own subscription.
    it('leaves a Go run on a thread alone, and still retires what the topic itself leaked', async () => {
      const { serverRow } = seedLeakedRow();
      const disconnect = vi.fn();
      const onThread = seedLeakedOp('execServerAgentRuntime', {
        serverId: 'op_1798459200000_agt_a_tpc_thread_go_0123456789abcdef',
        threadId: 'thread-1',
      });
      useChatStore.setState({
        gatewayConnections: {
          op_1798459200000_agt_a_tpc_thread_go_0123456789abcdef: {
            client: { disconnect },
            status: 'connected',
          } as never,
        },
      });
      const detail = vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(serverRow);

      expect(await useChatStore.getState().settleAllUnbackedTopicRuns()).toBe(0);
      expect(detail).not.toHaveBeenCalled();

      const onTopic = seedLeakedOp('execServerAgentRuntime', {
        serverId: 'op_1798459200000_agt_a_tpc_topic_go_0123456789abcdef',
      });
      const ofPreviousEngine = seedLeakedOp('execServerAgentRuntime', { threadId: 'thread-2' });
      expect(await useChatStore.getState().settleAllUnbackedTopicRuns()).toBe(2);
      const { gatewayConnections, operations } = useChatStore.getState();
      expect(operations[onThread].status).toBe('running');
      expect(
        gatewayConnections.op_1798459200000_agt_a_tpc_thread_go_0123456789abcdef,
      ).toBeDefined();
      expect(disconnect).not.toHaveBeenCalled();
      expect(operations[onTopic].status).toBe('completed');
      expect(operations[ofPreviousEngine].status).toBe('completed');
    });

    it('reads no server row at all when there is no local candidate', async () => {
      seedLeakedRow();
      const detail = vi.spyOn(topicService, 'getTopicDetail');

      const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

      expect(settled).toBe(0);
      expect(detail).not.toHaveBeenCalled();
    });

    // Client mode deliberately writes the topic back to `active` BEFORE awaiting
    // its optimistic plugin / content / user-message writes
    // (`conversationControl.ts`), so during that pre-dispatch phase an `active`
    // server row is the expected state while the interim op is still running —
    // and nothing has been dispatched, so there is no server operation to own it.
    // Retiring the op there makes `#wasInterimOpStopped` read it as a user Stop
    // and return without ever starting the continuation.
    it('leaves a live client-mode intervention alone while its own writes are pending', async () => {
      // Exactly what the client-mode path leaves on the row: no marker, `active`.
      seedLeakedRow({ metadata: {}, status: 'active' });
      const operationId = seedLeakedOp('submitToolInteraction', { serverOwned: false });
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue({
        agentId,
        id: topicId,
        metadata: {},
        sessionId: agentId,
        status: 'active',
        updatedAt: Date.now(),
      } as unknown as ChatTopic);

      const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

      const state = useChatStore.getState();
      expect(settled).toBe(0);
      expect(state.operations[operationId].status).toBe('running');
      expect(operationSelectors.isTopicVisiblyRunning(topicId)(state)).toBe(true);
    });

    // The row a leaked run must be retired on lives in ITS agent/group bucket.
    // Resolving that bucket from the currently active agent instead completed the
    // op but left the real row spinning.
    it('retires the row of the scope the op came from, not the active one', async () => {
      const { key, serverRow } = seedLeakedRow();
      // The user has since switched to a different agent.
      act(() => {
        useChatStore.setState({ activeAgentId: 'agent-b' });
      });
      const operationId = seedLeakedOp('execServerAgentRuntime');
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(serverRow);

      const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

      expect(settled).toBe(1);
      expect(useChatStore.getState().operations[operationId].status).toBe('completed');
      // The row that was actually pinning itself must stop spinning.
      expect(useChatStore.getState().topicDataMap[key].items[0]).toMatchObject({
        metadata: { runningOperation: null },
        status: 'active',
      });
    });

    // Group MAIN topic rows live in `group_${groupId}` even though the run's op
    // also carries the supervisor's agentId. Deriving the bucket from that pair
    // alone lands in `group_agent_${groupId}_${agentId}` and never finds the row.
    it('retires a group-main row from its own bucket', async () => {
      const groupId = 'group-1';
      const key = topicMapKey({ groupId });

      act(() => {
        useChatStore.setState({
          activeAgentId: undefined,
          activeGroupId: undefined,
          messageOperationMap: {},
          operations: {},
          operationsByContext: {},
          operationsByMessage: {},
          topicDataMap: {
            [key]: {
              currentPage: 0,
              hasMore: false,
              items: [
                {
                  agentId: 'supervisor-agent',
                  groupId,
                  id: topicId,
                  metadata: {
                    runningOperation: {
                      assistantMessageId: 'assistant-1',
                      operationId: serverOperationId,
                    },
                  },
                  status: 'running',
                  title: 'Leaked group topic',
                  updatedAt: Date.now(),
                } as unknown as ChatTopic,
              ],
              pageSize: 20,
              total: 1,
            },
          },
        });
      });

      let operationId = '';
      act(() => {
        operationId = useChatStore.getState().startOperation({
          context: { agentId: 'supervisor-agent', groupId, scope: 'group', topicId },
          metadata: { serverOperationId },
          type: 'execServerAgentRuntime',
        }).operationId;
      });
      const operation = useChatStore.getState().operations[operationId];
      useChatStore.setState({
        operations: {
          ...useChatStore.getState().operations,
          [operationId]: {
            ...operation,
            metadata: { ...operation.metadata, startTime: Date.now() - 60_000 },
          },
        },
      });
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue({
        agentId: 'supervisor-agent',
        groupId,
        id: topicId,
        metadata: {},
        status: 'active',
        updatedAt: Date.now(),
      } as unknown as ChatTopic);

      const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

      expect(settled).toBe(1);
      expect(useChatStore.getState().operations[operationId].status).toBe('completed');
      expect(useChatStore.getState().topicDataMap[key].items[0]).toMatchObject({
        metadata: { runningOperation: null },
        status: 'active',
      });
    });

    // A run that finished while the user was elsewhere settles the SERVER row to
    // `unread`. The sweep has to mirror that terminal status — stamping `active`
    // would hide the completion badge the user comes back for (and would clobber
    // `completed` / `failed` the same way).
    it("mirrors the server's terminal status instead of forcing active", async () => {
      const { key, serverRow } = seedLeakedRow();
      const operationId = seedLeakedOp('execServerAgentRuntime');
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue({
        ...serverRow,
        status: 'unread',
      } as ChatTopic);

      const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

      expect(settled).toBe(1);
      expect(useChatStore.getState().operations[operationId].status).toBe('completed');
      expect(useChatStore.getState().topicDataMap[key].items[0]).toMatchObject({
        metadata: { runningOperation: null },
        status: 'unread',
      });
    });

    // The counter-case: an op that pins the row ON PURPOSE without a server-side
    // run. `autoRetryPending` is held across the heterogeneous overload countdown
    // — longest window 30s ± 20% jitter, i.e. past the sweep's own 30s settle
    // age. Retiring it would make `isHeteroOverloadWaitAborted` read a
    // non-running op as "the user cancelled" and silently exhaust the retry
    // sequence, so it has to stay outside the settleable set.
    it('never retires an intentional local-only retry wait', async () => {
      const { key, serverRow } = seedLeakedRow();
      // Seeded as server-owned on purpose: the structural server-owned gate would
      // otherwise mask a regression in the policy list, and the policy list is the
      // thing this test pins.
      const operationId = seedLeakedOp('autoRetryPending', { serverOwned: true });
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(serverRow);

      const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

      const state = useChatStore.getState();
      expect(settled).toBe(0);
      expect(state.operations[operationId].status).toBe('running');
      expect(operationSelectors.isTopicVisiblyRunning(topicId)(state)).toBe(true);
      // Excluded from the candidate scan entirely, not merely spared by the
      // server's answer.
      expect(topicService.getTopicDetail).not.toHaveBeenCalled();
      expect(state.topicDataMap[key].items[0].status).toBe('running');
    });

    // The transport is keyed by the SERVER operation id, not by this tab's local
    // op id (`connectToGateway` stores under `result.operationId`). A teardown
    // that looked the connection up by the local id silently tore nothing down
    // and left a v1 reconnect timer / mux subscription alive for a finished run.
    it("tears the transport down under the server's operation id", async () => {
      const { serverRow } = seedLeakedRow();
      const operationId = seedLeakedOp('execServerAgentRuntime');
      const disconnect = vi.fn();
      useChatStore.setState({
        gatewayConnections: {
          ...useChatStore.getState().gatewayConnections,
          [serverOperationId]: { client: { disconnect } as never, status: 'connecting' },
        },
      });
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(serverRow);

      const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

      expect(settled).toBe(1);
      expect(useChatStore.getState().operations[operationId].status).toBe('completed');
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(useChatStore.getState().gatewayConnections[serverOperationId]).toBeUndefined();
    });

    // A lost terminal frame skips BOTH halves of a run's completion: retiring the
    // op AND draining the input queue (`buildRunLifecycle.completeRun` on success,
    // `reconcileServerOperation` on a completed snapshot). The sweep now closes
    // the second half too — but only for a run the server actually COMPLETED, on
    // the same queue-aware path those two use.
    it('drains a follow-up queued behind a leaked run the server completed', async () => {
      const { serverRow } = seedLeakedRow();
      const operationId = seedLeakedOp('execServerAgentRuntime');
      const contextKey = messageMapKey({ agentId, topicId });
      const readOutcome = vi
        .spyOn(aiAgentService, 'getOperationStatus')
        .mockResolvedValue({ isCompleted: true } as never);
      const sendMessage = vi
        .spyOn(useChatStore.getState(), 'sendMessage')
        .mockResolvedValue(undefined as never);
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(serverRow);
      act(() => {
        useChatStore.setState({
          queuedMessages: {
            [contextKey]: [
              { content: 'queued follow-up', createdAt: 1, id: 'q1', interruptMode: 'soft' },
            ],
          },
        });
      });

      const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

      expect(settled).toBe(1);
      expect(useChatStore.getState().operations[operationId].status).toBe('completed');
      // The outcome is read by the SERVER operation id, and only because a
      // follow-up actually needs rescuing.
      expect(readOutcome).toHaveBeenCalledWith({ operationId: serverOperationId });
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'queued follow-up' }),
      );
      expect(useChatStore.getState().queuedMessages[contextKey] ?? []).toEqual([]);
    });

    // The counter-case: a failed / cancelled run PRESERVES its queued follow-up
    // (every terminal path does), so the sweep must not auto-send it on an
    // outcome that is not a completion.
    it('keeps a follow-up queued behind a leaked run that did NOT complete', async () => {
      const { serverRow } = seedLeakedRow();
      const operationId = seedLeakedOp('execServerAgentRuntime');
      const contextKey = messageMapKey({ agentId, topicId });
      vi.spyOn(aiAgentService, 'getOperationStatus').mockResolvedValue({
        isCompleted: false,
      } as never);
      const sendMessage = vi
        .spyOn(useChatStore.getState(), 'sendMessage')
        .mockResolvedValue(undefined as never);
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(serverRow);
      act(() => {
        useChatStore.setState({
          queuedMessages: {
            [contextKey]: [
              { content: 'queued follow-up', createdAt: 1, id: 'q1', interruptMode: 'soft' },
            ],
          },
        });
      });

      const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

      expect(settled).toBe(1);
      expect(useChatStore.getState().operations[operationId].status).toBe('completed');
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(sendMessage).not.toHaveBeenCalled();
      expect(useChatStore.getState().queuedMessages[contextKey]).toHaveLength(1);
    });

    // Retiring a leaked op with an empty queue must not pay for the outcome read:
    // there is nothing to drain, so the sweep stays as cheap as it was.
    it('never reads the run outcome when nothing is queued behind it', async () => {
      const { serverRow } = seedLeakedRow();
      seedLeakedOp('execServerAgentRuntime');
      const readOutcome = vi.spyOn(aiAgentService, 'getOperationStatus');
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(serverRow);

      const settled = await useChatStore.getState().settleAllUnbackedTopicRuns();

      expect(settled).toBe(1);
      expect(readOutcome).not.toHaveBeenCalled();
    });

    // The user-visible contract: opening the sidebar runs the watchdog, and the
    // watchdog must retire a leak the server cannot see. Before the mirror sweep
    // existed this test hung on a `running` op forever — the spinner and elapsed
    // clock the user reported.
    it('retires a local-only leak through cleanupStaleRunningTopics', async () => {
      const { key, serverRow } = seedLeakedRow();
      const operationId = seedLeakedOp('submitToolInteraction');
      // Nothing is `running` on the SERVER: the topic was already retired, so it
      // never appears in the watchdog's own `statuses: ['running']` query.
      vi.spyOn(topicService, 'queryTopics').mockResolvedValue([]);
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(serverRow);

      await act(async () => {
        await useChatStore.getState().cleanupStaleRunningTopics();
      });

      await waitFor(() => {
        expect(useChatStore.getState().operations[operationId].status).toBe('completed');
      });
      expect(operationSelectors.isTopicVisiblyRunning(topicId)(useChatStore.getState())).toBe(
        false,
      );
      expect(useChatStore.getState().topicDataMap[key].items[0]).toMatchObject({
        metadata: { runningOperation: null },
        status: 'active',
      });
    });
  });

  describe('syncScheduledTopicRun', () => {
    const agentId = 'sync-scheduled-agent';
    const topicId = 'sync-scheduled-topic';
    const key = topicMapKey({ agentId });

    const scheduledRun = {
      createdAt: '2026-07-22T00:00:00.000Z',
      failedAssistantMessageId: 'assistant-failed',
      kind: 'resume_after_rate_limit',
      runAt: '2026-07-22T05:00:00.000Z',
      source: 'heterogeneous_agent',
      updatedAt: '2026-07-22T00:00:00.000Z',
      userMessageId: 'user-1',
    };

    const seedScheduledTopic = (refreshMessages = vi.fn()) => {
      const topic = {
        id: topicId,
        metadata: { scheduledRun },
        status: 'scheduled',
        title: 'Parked topic',
      } as unknown as ChatTopic;

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          refreshMessages,
          topicDataMap: {
            [key]: { currentPage: 0, hasMore: false, items: [topic], pageSize: 20, total: 1 },
          },
        });
      });

      return refreshMessages;
    };

    it('folds a cron dispatch into the topic map and refetches messages', async () => {
      const { result } = renderHook(() => useChatStore());
      const refreshMessages = seedScheduledTopic();

      // The dispatcher has fired: status moved off `scheduled`, the schedule is
      // cleared and the live operation marker is seeded.
      const runningOperation = { assistantMessageId: 'assistant-new', operationId: 'op-1' };
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue({
        id: topicId,
        metadata: { runningOperation },
        status: 'running',
      } as any);

      let synced = false;
      await act(async () => {
        synced = await result.current.syncScheduledTopicRun(topicId);
      });

      expect(synced).toBe(true);
      // The patched map is what `useGatewayReconnect` reads — without this the
      // sitting client never attaches to the resumed stream (the original bug).
      expect(useChatStore.getState().topicDataMap[key].items[0]).toMatchObject({
        metadata: { runningOperation },
        status: 'running',
      });
      expect(refreshMessages).toHaveBeenCalled();
    });

    it('is a no-op while the server still parks the topic', async () => {
      const { result } = renderHook(() => useChatStore());
      const refreshMessages = seedScheduledTopic();

      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue({
        id: topicId,
        metadata: { scheduledRun },
        status: 'scheduled',
      } as any);

      let synced = true;
      await act(async () => {
        synced = await result.current.syncScheduledTopicRun(topicId);
      });

      expect(synced).toBe(false);
      expect(useChatStore.getState().topicDataMap[key].items[0].status).toBe('scheduled');
      expect(refreshMessages).not.toHaveBeenCalled();
    });

    it('keeps the topic parked while our own scheduled write is still in flight', async () => {
      const { result } = renderHook(() => useChatStore());
      const refreshMessages = vi.fn();
      // The pre-schedule row: the rate-limited turn parked the topic as 'failed'.
      const topic = {
        id: topicId,
        metadata: {},
        status: 'failed',
        title: 'Rate limited topic',
      } as unknown as ChatTopic;

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          refreshMessages,
          topicDataMap: {
            [key]: { currentPage: 0, hasMore: false, items: [topic], pageSize: 20, total: 1 },
          },
        });
      });

      // "Continue in ~1d 8h": the status is dispatched optimistically, the DB
      // write is still on the wire.
      let persistScheduled: () => void = () => {};
      vi.spyOn(topicService, 'updateTopic').mockReturnValueOnce(
        new Promise<void>((resolve) => {
          persistScheduled = () => resolve();
        }) as any,
      );
      act(() => {
        void result.current.updateTopicStatus({ status: 'scheduled', topicId });
      });
      expect(useChatStore.getState().topicDataMap[key].items[0].status).toBe('scheduled');

      // The watch this dispatch just armed fetches before the write lands, so
      // the server still reports the pre-schedule row.
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue({
        id: topicId,
        metadata: {},
        status: 'failed',
      } as any);

      let synced = true;
      await act(async () => {
        synced = await result.current.syncScheduledTopicRun(topicId);
      });

      expect(synced).toBe(false);
      // Reverting here is what made the button read as a no-op until clicked twice.
      expect(useChatStore.getState().topicDataMap[key].items[0].status).toBe('scheduled');
      expect(refreshMessages).not.toHaveBeenCalled();

      persistScheduled();
    });

    it('folds in a stale row once the scheduled write failed to persist', async () => {
      const { result } = renderHook(() => useChatStore());
      const refreshMessages = vi.fn();
      const topic = {
        id: topicId,
        metadata: {},
        status: 'failed',
        title: 'Rate limited topic',
      } as unknown as ChatTopic;

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          refreshMessages,
          topicDataMap: {
            [key]: { currentPage: 0, hasMore: false, items: [topic], pageSize: 20, total: 1 },
          },
        });
      });

      // The persist rejects — the pin is dropped, so nothing should suppress the
      // server's view of the topic any more.
      vi.spyOn(topicService, 'updateTopic').mockRejectedValueOnce(new Error('offline'));
      await act(async () => {
        await result.current.updateTopicStatus({ status: 'scheduled', topicId });
      });

      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue({
        id: topicId,
        metadata: {},
        status: 'failed',
      } as any);

      let synced = false;
      await act(async () => {
        synced = await result.current.syncScheduledTopicRun(topicId);
      });

      expect(synced).toBe(true);
      expect(useChatStore.getState().topicDataMap[key].items[0].status).toBe('failed');
    });

    it('does not fetch at all when the store topic is not scheduled', async () => {
      const { result } = renderHook(() => useChatStore());
      const refreshMessages = vi.fn();
      const topic = { id: topicId, status: 'active', title: 'Live topic' } as unknown as ChatTopic;

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          refreshMessages,
          topicDataMap: {
            [key]: { currentPage: 0, hasMore: false, items: [topic], pageSize: 20, total: 1 },
          },
        });
      });

      const detailSpy = vi.spyOn(topicService, 'getTopicDetail');

      let synced = true;
      await act(async () => {
        synced = await result.current.syncScheduledTopicRun(topicId);
      });

      expect(synced).toBe(false);
      expect(detailSpy).not.toHaveBeenCalled();
      expect(refreshMessages).not.toHaveBeenCalled();
    });

    it('folds in waiting_run_slot claim and runningOperation updates while still scheduled', async () => {
      const { result } = renderHook(() => useChatStore());
      const refreshMessages = vi.fn();
      const waitingRun = {
        createdAt: '2026-07-22T00:00:00.000Z',
        kind: 'waiting_run_slot',
        runAt: '2026-07-22T00:00:15.000Z',
        scope: 'personal',
        updatedAt: '2026-07-22T00:00:00.000Z',
        userMessageId: 'user-1',
      };
      const topic = {
        id: topicId,
        metadata: { scheduledRun: waitingRun },
        status: 'scheduled',
        title: 'Queued topic',
      } as unknown as ChatTopic;

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          refreshMessages,
          topicDataMap: {
            [key]: { currentPage: 0, hasMore: false, items: [topic], pageSize: 20, total: 1 },
          },
        });
      });

      const runningOperation = { assistantMessageId: 'assistant-1', operationId: 'op-1' };
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue({
        id: topicId,
        metadata: {
          runningOperation,
          scheduledRun: {
            ...waitingRun,
            claim: {
              claimedAt: '2026-07-22T00:00:01.000Z',
              expiresAt: '2026-07-22T00:05:01.000Z',
              id: 'claim-1',
            },
          },
        },
        status: 'scheduled',
      } as any);

      let synced = false;
      await act(async () => {
        synced = await result.current.syncScheduledTopicRun(topicId);
      });

      expect(synced).toBe(true);
      expect(useChatStore.getState().topicDataMap[key].items[0].metadata).toMatchObject({
        runningOperation,
        scheduledRun: expect.objectContaining({
          claim: expect.objectContaining({ id: 'claim-1' }),
        }),
      });
      expect(refreshMessages).not.toHaveBeenCalled();
    });
  });
});
