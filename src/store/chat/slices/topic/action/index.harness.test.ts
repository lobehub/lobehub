import { afterEach, describe, expect, it, vi } from 'vitest';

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
const upgrade = () =>
  useChatStore.getState().updateTopicMetadata('topic-harness', { harness: 'go-v1' });

describe('confirmed Topic harness binding', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useChatStore.setState({ activeAgentId: undefined, topicDataMap: {} });
  });

  it('waits for acknowledgement and merges into the latest topic row', async () => {
    seed('first');
    vi.spyOn(topicService, 'updateTopicMetadata').mockResolvedValueOnce([]);
    const refresh = vi.spyOn(useChatStore.getState(), 'refreshTopic').mockResolvedValue(undefined);

    const pending = upgrade();
    expect(current()?.harness).toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
    seed('newer');
    await pending;

    expect(current()).toEqual({ harness: 'go-v1', heteroSessionId: 'newer' });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('does not recreate a topic that disappeared while the upgrade was in flight', async () => {
    seed('first');
    vi.spyOn(topicService, 'updateTopicMetadata').mockResolvedValueOnce([]);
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
    const write = vi.spyOn(topicService, 'updateTopicMetadata').mockResolvedValueOnce([]);
    const dispatch = vi.spyOn(useChatStore.getState(), 'internal_dispatchTopic');
    const refresh = vi.spyOn(useChatStore.getState(), 'refreshTopic').mockResolvedValue(undefined);

    await upgrade();

    expect(write).toHaveBeenCalledWith('topic-harness', { harness: 'go-v1' });
    expect(dispatch).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledOnce();
  });
});
