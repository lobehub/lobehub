import { describe, expect, it, vi } from 'vitest';

import type { ChatStore } from '@/store/chat/store';

import { releaseClientTopicRun } from './releaseClientTopicRun';

const createStore = (overrides: Partial<ChatStore> = {}) => {
  const updateTopicStatus = vi.fn().mockResolvedValue(undefined);
  const state = {
    activeTopicId: 'topic-1',
    operations: {},
    updateTopicStatus,
    ...overrides,
  } as unknown as ChatStore;

  return { get: () => state, updateTopicStatus };
};

const context = { agentId: 'agent-1', topicId: 'topic-1' };

describe('releaseClientTopicRun', () => {
  it.each(['cancelled', 'failed', 'success'] as const)(
    'resets the watched topic to active (%s)',
    async (disposition) => {
      const { get, updateTopicStatus } = createStore();

      await releaseClientTopicRun(get, { context, disposition, operationId: 'op-1' });

      expect(updateTopicStatus).toHaveBeenCalledWith({
        agentId: 'agent-1',
        groupId: undefined,
        status: 'active',
        topicId: 'topic-1',
      });
    },
  );

  it('leaves a clean end the user is not watching to markTopicUnread', async () => {
    const { get, updateTopicStatus } = createStore({ activeTopicId: 'other-topic' });

    await releaseClientTopicRun(get, { context, disposition: 'success', operationId: 'op-1' });

    expect(updateTopicStatus).not.toHaveBeenCalled();
  });

  it('resets a stopped topic the user is not watching', async () => {
    const { get, updateTopicStatus } = createStore({ activeTopicId: 'other-topic' });

    await releaseClientTopicRun(get, { context, disposition: 'cancelled', operationId: 'op-1' });

    expect(updateTopicStatus).toHaveBeenCalledWith(expect.objectContaining({ status: 'active' }));
  });

  it('leaves the topic to a newer top-level run on it', async () => {
    const { get, updateTopicStatus } = createStore({
      operations: {
        'op-2': {
          context: { agentId: 'agent-1', topicId: 'topic-1' },
          id: 'op-2',
          status: 'running',
          type: 'execAgentRuntime',
        },
      } as unknown as ChatStore['operations'],
    });

    await releaseClientTopicRun(get, { context, disposition: 'failed', operationId: 'op-1' });

    expect(updateTopicStatus).not.toHaveBeenCalled();
  });

  it('does not count the ending run itself as a newer run', async () => {
    const { get, updateTopicStatus } = createStore({
      operations: {
        'op-1': {
          context: { agentId: 'agent-1', topicId: 'topic-1' },
          id: 'op-1',
          status: 'running',
          type: 'execAgentRuntime',
        },
      } as unknown as ChatStore['operations'],
    });

    await releaseClientTopicRun(get, { context, disposition: 'failed', operationId: 'op-1' });

    expect(updateTopicStatus).toHaveBeenCalledTimes(1);
  });

  it('gives nothing back for a sub-agent run or a run without a topic', async () => {
    const { get, updateTopicStatus } = createStore();

    await releaseClientTopicRun(get, {
      context: { ...context, scope: 'sub_agent' },
      disposition: 'failed',
      operationId: 'op-1',
    });
    await releaseClientTopicRun(get, {
      context: { agentId: 'agent-1' },
      disposition: 'failed',
      operationId: 'op-1',
    });

    expect(updateTopicStatus).not.toHaveBeenCalled();
  });

  it('carries the group scope so the patch lands in the visible bucket', async () => {
    const { get, updateTopicStatus } = createStore();

    await releaseClientTopicRun(get, {
      context: { agentId: 'agent-1', groupId: 'group-1', scope: 'group', topicId: 'topic-1' },
      disposition: 'cancelled',
      operationId: 'op-1',
    });

    expect(updateTopicStatus).toHaveBeenCalledWith({
      agentId: 'agent-1',
      groupId: 'group-1',
      scope: 'group',
      status: 'active',
      topicId: 'topic-1',
    });
  });

  it('never rejects when the write fails', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { get, updateTopicStatus } = createStore();
    updateTopicStatus.mockRejectedValue(new Error('network'));

    await expect(
      releaseClientTopicRun(get, { context, disposition: 'failed', operationId: 'op-1' }),
    ).resolves.toBeUndefined();
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });
});
