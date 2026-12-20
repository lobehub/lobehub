import type { ChatTopic } from '@lobechat/types';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { topicSelectors } from '@/store/chat/selectors';

import { useRestoreServerQueue } from './useRestoreServerQueue';

const { config, restoreServerQueuedMessages } = vi.hoisted(() => ({
  config: { goAgentGatewayUrl: undefined as string | undefined },
  restoreServerQueuedMessages: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/store/serverConfig', () => ({
  useServerConfigStore: (read: (state: unknown) => unknown) =>
    read({ serverConfig: config, serverConfigInit: true }),
}));
vi.mock('@/store/chat/slices/agentRun/actions/transports/gateway/serverSteerQueue', () => ({
  restoreServerQueuedMessages,
}));

describe('useRestoreServerQueue', () => {
  beforeEach(() => restoreServerQueuedMessages.mockClear());
  afterEach(() => vi.restoreAllMocks());

  it('waits for the binding and reads only the queue of a previously accepted legacy run', () => {
    const context = { agentId: 'agt-1', topicId: 'tpc-1' };
    config.goAgentGatewayUrl = 'http://localhost:19431';
    let topic: ChatTopic | undefined;
    vi.spyOn(topicSelectors, 'getTopicById').mockImplementation(() => () => topic);
    const { rerender, unmount } = renderHook(() => useRestoreServerQueue(context, true));
    try {
      topic = { id: 'tpc-1', metadata: { harness: 'go-v1' } } as ChatTopic;
      rerender();
      topic = { ...topic, metadata: { runningOperation: { engine: 'go-v1' } } } as ChatTopic;
      rerender();
      expect(restoreServerQueuedMessages).not.toHaveBeenCalled();
      topic = {
        ...topic,
        metadata: { harness: 'go-v1', runningOperation: { operationId: 'old' } },
      } as ChatTopic;
      rerender();
      expect(restoreServerQueuedMessages).toHaveBeenCalledExactlyOnceWith(
        expect.any(Function),
        context,
      );
    } finally {
      unmount();
      config.goAgentGatewayUrl = undefined;
    }
  });

  // ROOT CAUSE:
  //
  // Reconnecting to a running operation was the only path that read the
  // server queue back. Follow-ups that went back to the queue after their
  // next turn failed to start sat behind an idle topic, which never showed
  // them when reopened.
  //
  // Before: only a reconnect restored them.
  // After: opening the conversation does too.
  it('reads the server queue back when a conversation opens, once per conversation', () => {
    const context = { agentId: 'agt-1', topicId: 'tpc-1' };
    const { rerender } = renderHook(({ ctx }) => useRestoreServerQueue(ctx, true), {
      initialProps: { ctx: context },
    });
    rerender({ ctx: { ...context } });
    expect(restoreServerQueuedMessages).toHaveBeenCalledTimes(1);
    expect(restoreServerQueuedMessages).toHaveBeenCalledWith(expect.any(Function), context);

    rerender({ ctx: { ...context, topicId: 'tpc-2' } });
    expect(restoreServerQueuedMessages).toHaveBeenCalledTimes(2);
  });

  it('skips threads, new conversations and surfaces without a queue', () => {
    renderHook(() =>
      useRestoreServerQueue({ agentId: 'agt-1', threadId: 'thd-1', topicId: 'tpc-1' }, true),
    );
    renderHook(() => useRestoreServerQueue({ agentId: 'agt-1', topicId: null }, true));
    renderHook(() => useRestoreServerQueue({ agentId: 'agt-1', topicId: 'tpc-1' }, false));
    expect(restoreServerQueuedMessages).not.toHaveBeenCalled();
  });
});
