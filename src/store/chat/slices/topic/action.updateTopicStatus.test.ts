import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { topicService } from '@/services/topic';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import { type ChatTopic } from '@/types/topic';

import { useChatStore } from '../../store';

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

  // ROOT CAUSE (#17723):
  //
  // A client run writes `running` when it starts and `active` when it ends,
  // both fire-and-forget. A Stop (or a failure) soon after the start sent the
  // second request while the first was still in flight, and whichever the
  // server committed last won: `running` could land after `active` and stick.
  //
  // Before: each status write went to the server on its own.
  // After: a topic's writes reach the server one after another, in issue order.
  it('persists a later status only after the earlier write for the topic settles', async () => {
    seedActiveTopic('status-order-topic');
    let finishRunningWrite!: () => void;
    const persisted: string[] = [];
    const updateSpy = vi
      .spyOn(topicService, 'updateTopic')
      .mockImplementation(async (_id, patch) => {
        if (patch.status === 'running') {
          await new Promise<void>((resolve) => {
            finishRunningWrite = resolve;
          });
        }
        persisted.push(patch.status as string);
        return undefined as any;
      });

    const store = useChatStore.getState();
    const running = store.updateTopicStatus({
      agentId: 'agent-1',
      status: 'running',
      topicId: 'status-order-topic',
    });
    const active = store.updateTopicStatus({
      agentId: 'agent-1',
      status: 'active',
      topicId: 'status-order-topic',
    });

    // `active` waits behind the in-flight `running` request.
    await Promise.resolve();
    await Promise.resolve();
    expect(updateSpy).toHaveBeenCalledTimes(1);

    finishRunningWrite();
    await act(() => Promise.all([running, active]));

    expect(persisted).toEqual(['running', 'active']);
  });

  it('keeps writing after an earlier write for the topic failed', async () => {
    seedActiveTopic('status-order-failed-topic');
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const updateSpy = vi
      .spyOn(topicService, 'updateTopic')
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue(undefined as any);

    const store = useChatStore.getState();
    await act(() =>
      Promise.all([
        store.updateTopicStatus({
          agentId: 'agent-1',
          status: 'running',
          topicId: 'status-order-failed-topic',
        }),
        store.updateTopicStatus({
          agentId: 'agent-1',
          status: 'active',
          topicId: 'status-order-failed-topic',
        }),
      ]),
    );

    expect(updateSpy).toHaveBeenLastCalledWith('status-order-failed-topic', { status: 'active' });
    expect(consoleSpy).toHaveBeenCalledWith(
      '[updateTopicStatus] persist failed:',
      expect.any(Error),
    );
  });
});
