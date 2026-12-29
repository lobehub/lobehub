import type { UIChatMessage } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as RealtimeModule from '@/libs/realtime';
import type { RealtimeEvent, RealtimeStatus, RealtimeTopic } from '@/libs/realtime';
import { createReplicaState } from '@/libs/replica';
import { messageService } from '@/services/message';
import { clearMessageListClientCacheState } from '@/services/message/cache';
import { topicService } from '@/services/topic';
import { useChatStore } from '@/store/chat';
import {
  hasPendingInterventions,
  INTERVENTION_REFRESH_INTERVAL,
} from '@/store/chat/utils/interventionSync';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { resetInterventionSnapshotSupport } from './transcript';

vi.mock('@/services/message', () => {
  const getMessages = vi.fn();
  return {
    messageService: {
      getEarlierMessages: vi.fn(),
      getInterventionSnapshot: vi.fn(),
      getMessages,
      getMessageListPage: vi.fn(async (params: unknown) => ({
        messages: await getMessages(params),
        olderCursor: null,
      })),
    },
  };
});
const push = vi.hoisted(() => ({
  handlers: [] as Array<{ handler: (event: RealtimeEvent) => void; topic: RealtimeTopic }>,
  status: 'off' as RealtimeStatus,
}));
vi.mock('@/libs/realtime', async (importOriginal) => ({
  ...(await importOriginal<typeof RealtimeModule>()),
  getTopicsStatus: () => push.status,
  subscribeRealtimeTopic: (topic: RealtimeTopic, handler: (event: RealtimeEvent) => void) => {
    const entry = { handler, topic };
    push.handlers.push(entry);
    return () => push.handlers.splice(push.handlers.indexOf(entry), 1);
  },
  subscribeTopicsStatus: () => () => {},
}));
vi.mock('@/services/topic', () => ({ topicService: { getTopicDetail: vi.fn() } }));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  getActiveWorkspaceId: () => undefined,
  useActiveWorkspaceId: () => undefined,
}));

const context = { agentId: 'sync-agent', threadId: null, topicId: 'sync-topic' };
const pending: UIChatMessage = {
  content: '',
  createdAt: 1,
  id: 'question',
  role: 'tool',
  tool_call_id: 'call-1',
  updatedAt: 10,
  pluginIntervention: { status: 'pending' },
};

const key = messageMapKey(context);
/** A conversation whose loaded transcript holds one unanswered approval. */
const seedPending = () =>
  useChatStore.setState({
    dbMessagesMap: { [key]: [pending] },
    messagePagingMap: {},
    messageReplica: createReplicaState(),
    messagesMap: {},
  });

/**
 * Separate file: a card that stays pending keeps its key in the transcript's module-level pending
 * set, which would leak into the other polling tests.
 */
describe('pending approval poll with push', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    push.handlers.length = 0;
    clearMessageListClientCacheState();
    useChatStore.setState({ topicDataMap: {}, topicDetailMap: {} });
    vi.mocked(messageService.getMessages).mockResolvedValue([pending]);
    vi.mocked(messageService.getMessageListPage).mockImplementation(async (params) => ({
      messages: await messageService.getMessages(params),
      olderCursor: null,
    }));
    vi.mocked(topicService.getTopicDetail).mockResolvedValue(null);
    resetInterventionSnapshotSupport();
    vi.mocked(messageService.getInterventionSnapshot).mockRejectedValue(new Error('timeout'));
  });

  afterEach(() => {
    push.status = 'off';
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const mountPolling = async () => {
    seedPending();
    const cache = new Map();
    const view = renderHook(
      () => {
        const hasPending = useChatStore((state) =>
          hasPendingInterventions(state.dbMessagesMap[key] ?? []),
        );
        useChatStore.getState().useFetchMessages(context, {
          refreshInterval: hasPending ? INTERVENTION_REFRESH_INTERVAL : 0,
          syncInterventions: true,
        });
      },
      {
        wrapper: ({ children }: PropsWithChildren) =>
          createElement(SWRConfig, { value: { provider: () => cache } }, children),
      },
    );
    await act(async () => {
      await Promise.resolve();
    });
    return view;
  };

  const readsDuring = async (ms: number) => {
    const before = vi.mocked(messageService.getMessages).mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
    return vi.mocked(messageService.getMessages).mock.calls.length - before;
  };

  it("listens for the topic's runs and for answers", async () => {
    const view = await mountPolling();
    expect(push.handlers.map(({ topic }) => topic)).toEqual([
      { kind: 'operation', topicId: 'sync-topic' },
      { kind: 'user', topic: 'interventions' },
    ]);
    view.unmount();
    expect(push.handlers).toHaveLength(0);
  });

  it('relaxes the card poll to the run safety net while push is live', async () => {
    push.status = 'live';
    const view = await mountPolling();
    await readsDuring(1000);
    expect(await readsDuring(58_000)).toBe(0);
    expect(await readsDuring(2000)).toBeGreaterThanOrEqual(1);
    view.unmount();
  });

  it('checks a card that arrived over the stream at once on an answer notice', async () => {
    // Regression (local gateway run): the card came in over the run stream, no head read had
    // seen it yet, and the notice was ignored until the next safety tick ~20s later.
    push.status = 'live';
    vi.mocked(messageService.getMessages).mockResolvedValue([]);
    const view = await mountPolling();
    await readsDuring(1000);
    act(() => {
      useChatStore.setState({ dbMessagesMap: { [key]: [pending] } });
    });
    await readsDuring(100);
    const answer = push.handlers.find(({ topic }) => topic.kind === 'user')!;
    answer.handler({ kind: 'user', topic: 'interventions' });
    expect(await readsDuring(100)).toBeGreaterThanOrEqual(1);
    view.unmount();
  });

  it('checks the card at once when an answer notice arrives', async () => {
    push.status = 'live';
    const view = await mountPolling();
    await readsDuring(1000);
    const answer = push.handlers.find(({ topic }) => topic.kind === 'user')!;
    answer.handler({ kind: 'user', topic: 'interventions' });
    expect(await readsDuring(100)).toBeGreaterThanOrEqual(1);
    view.unmount();
  });
});
