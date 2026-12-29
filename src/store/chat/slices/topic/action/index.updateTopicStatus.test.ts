import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { topicService } from '@/services/topic';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import { type ChatTopic } from '@/types/topic';

import { useChatStore } from '../../../store';

afterEach(() => {
  vi.restoreAllMocks();
});

/** Seed a loaded topic row whose local status is `active`. */
const seedActiveTopic = (topicId: string) => {
  const key = topicMapKey({ agentId: 'agent-1' });
  useChatStore.setState({
    topicDataMap: {
      [key]: { items: [{ id: topicId, status: 'active' } as ChatTopic] } as any,
    },
  });
};

describe('updateTopicStatus', () => {
  // ROOT CAUSE:
  //
  // A paused run that ends while its topic is open pins the local row `active`
  // without persisting it, so the server can still read `waitingForHuman`.
  // Stopping the run an approval resumed then wrote `active`, which the
  // same-status shortcut swallowed: the sidebar kept "waiting for you".
  //
  // Before: a write matching the local row never reached the server.
  // After: `force` persists it anyway.
  it('skips a write that matches the local row', async () => {
    // Unique ids: pending status writes outlive the store state between tests.
    seedActiveTopic('status-skip-topic');
    const updateSpy = vi.spyOn(topicService, 'updateTopic').mockResolvedValue(undefined as any);

    await act(() =>
      useChatStore
        .getState()
        .updateTopicStatus({ agentId: 'agent-1', status: 'active', topicId: 'status-skip-topic' }),
    );

    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('persists a forced write even when the local row already matches', async () => {
    seedActiveTopic('status-force-topic');
    const updateSpy = vi.spyOn(topicService, 'updateTopic').mockResolvedValue(undefined as any);

    await act(() =>
      useChatStore.getState().updateTopicStatus({
        agentId: 'agent-1',
        force: true,
        status: 'active',
        topicId: 'status-force-topic',
      }),
    );

    expect(updateSpy).toHaveBeenCalledWith('status-force-topic', { status: 'active' });
  });

  it('sends the run id with a run-status write so the server can drop a late one', async () => {
    seedActiveTopic('status-run-topic');
    const updateSpy = vi.spyOn(topicService, 'updateTopic').mockResolvedValue(undefined as any);

    await act(() =>
      useChatStore.getState().updateTopicStatus({
        agentId: 'agent-1',
        runOperationId: 'server-op-1',
        status: 'running',
        topicId: 'status-run-topic',
      }),
    );

    expect(updateSpy).toHaveBeenCalledWith(
      'status-run-topic',
      { status: 'running' },
      { runOperationId: 'server-op-1' },
    );
  });

  it('releases the optimistic running pin when the server drops a late runOperationId write', async () => {
    const topicId = 'status-dropped-late-run';
    seedActiveTopic(topicId);
    vi.spyOn(topicService, 'updateTopic').mockResolvedValue([] as any);

    await act(() =>
      useChatStore.getState().updateTopicStatus({
        agentId: 'agent-1',
        runOperationId: 'server-op-settled',
        status: 'running',
        topicId,
      }),
    );

    // Server returned [] (dropped because `lastSettledOperationId === 'server-op-settled'`),
    // so the optimistic 'running' pin must be released rather than blocking subsequent
    // status reconciliation (such as `internal_settleTopicRead` clearing an 'unread' row).
    const key = topicMapKey({ agentId: 'agent-1' });
    useChatStore.setState({
      topicDataMap: {
        [key]: { items: [{ id: topicId, status: 'unread' } as ChatTopic] } as any,
      },
    });
    act(() => {
      useChatStore.getState().internal_settleTopicRead({ status: 'active', topicId });
    });

    expect(useChatStore.getState().topicDataMap[key]?.items[0].status).toBe('active');
  });
});
