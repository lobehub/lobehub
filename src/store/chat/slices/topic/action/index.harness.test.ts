import { afterEach, describe, expect, it, vi } from 'vitest';

import { aiAgentService } from '@/services/aiAgent';
import { topicService } from '@/services/topic';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';

import { useChatStore } from '../../../store';

const key = topicMapKey({ agentId: 'agent-harness' });
const seed = (sessionId: string) =>
  useChatStore.setState({
    activeAgentId: 'agent-harness',
    topicDataMap: {
      [key]: {
        currentPage: 1,
        hasMore: false,
        items: [
          {
            createdAt: 1,
            id: 'topic-harness',
            metadata: { heteroSessionId: sessionId },
            title: 'Topic',
            updatedAt: 1,
          },
        ],
        pageSize: 20,
        total: 1,
      },
    },
  });
const current = () => useChatStore.getState().topicDataMap[key]?.items[0]?.metadata;
const change = {
  at: '2026-12-29T00:00:00.000Z',
  by: 'u',
  source: 'user' as const,
  to: 'go-v1' as const,
};
const saved = {
  change,
  changed: true,
  engine: 'legacy' as const,
  nextEngine: 'go-v1' as const,
  paused: false,
  topicId: 'topic-harness',
  waitingFor: [],
};
const upgrade = () => useChatStore.getState().switchTopicEngine('topic-harness', 'go-v1');

describe('switching the engine of a topic', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useChatStore.setState({ activeAgentId: undefined, topicDataMap: {} });
  });

  it('waits for acknowledgement and merges into the latest topic row', async () => {
    seed('first');
    vi.spyOn(topicService, 'switchTopicHarness').mockResolvedValueOnce(saved);
    const refresh = vi.spyOn(useChatStore.getState(), 'refreshTopic').mockResolvedValue(undefined);

    const pending = upgrade();
    expect(current()?.harnessUpgrade).toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
    seed('newer');
    await pending;

    expect(current()).toEqual({ harnessUpgrade: change, heteroSessionId: 'newer' });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('does not recreate a topic that disappeared while the switch was in flight', async () => {
    seed('first');
    vi.spyOn(topicService, 'switchTopicHarness').mockResolvedValueOnce(saved);
    const dispatch = vi.spyOn(useChatStore.getState(), 'internal_dispatchTopic');
    vi.spyOn(useChatStore.getState(), 'refreshTopic').mockResolvedValue(undefined);
    const pending = upgrade();
    useChatStore.setState({ topicDataMap: {} });
    await pending;
    expect(dispatch).not.toHaveBeenCalled();
    expect(current()).toBeUndefined();
  });

  it('persists an unloaded topic without an optimistic local write', async () => {
    useChatStore.setState({ topicDataMap: {} });
    const write = vi.spyOn(topicService, 'switchTopicHarness').mockResolvedValueOnce(saved);
    const dispatch = vi.spyOn(useChatStore.getState(), 'internal_dispatchTopic');
    const refresh = vi.spyOn(useChatStore.getState(), 'refreshTopic').mockResolvedValue(undefined);

    await upgrade();

    expect(write).toHaveBeenCalledWith('topic-harness', 'go-v1');
    expect(dispatch).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('changes nothing here when the server refuses', async () => {
    seed('first');
    vi.spyOn(topicService, 'switchTopicHarness').mockRejectedValueOnce(new Error('refused'));
    await expect(upgrade()).rejects.toThrow('refused');
    expect(current()).toEqual({ heteroSessionId: 'first' });
  });

  it('stops what the topic waits for, and closes the cards of a round that asks', async () => {
    const asks = (id: string, batchId: string) => ({
      agentId: 'agent-harness',
      id,
      pluginIntervention: { batchId, operationId: 'asking', status: 'pending' },
      role: 'tool',
    });
    const stopPendingApproval = vi.fn(async () => {});
    const refreshMessages = vi.fn(async () => {});
    useChatStore.setState({
      dbMessagesMap: { k: [asks('m1', 'b'), asks('m2', 'b')] as never },
      refreshMessages,
      stopPendingApproval,
    });
    const interrupt = vi
      .spyOn(aiAgentService, 'interruptTask')
      .mockResolvedValue({ success: true } as never);

    await useChatStore.getState().stopTopicRounds('topic-harness', ['asking', 'running']);
    expect(interrupt.mock.calls).toEqual([[{ operationId: 'running', topicId: 'topic-harness' }]]);
    expect(stopPendingApproval).toHaveBeenCalledWith(
      ['m1', 'm2'],
      expect.objectContaining({ agentId: 'agent-harness', topicId: 'topic-harness' }),
    );
    expect(refreshMessages).toHaveBeenCalledOnce();
  });
});
