import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { aiAgentService } from '@/services/aiAgent';
import { useChatStore } from '@/store/chat';

import { createStore } from '../../index';

describe('commitScheduledSend', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * @example Send with 09:00 armed for agent A; while the request is pending the
   * composer moves to agent B and arms 10:00 for the next message.
   */
  it('schedules what Send captured and keeps a time armed while the request was pending', async () => {
    const store = createStore({ context: { agentId: 'agent-a', threadId: null, topicId: null } });
    let resolveRequest!: () => void;
    const scheduleAgentRun = vi.spyOn(aiAgentService, 'scheduleAgentRun').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = () => resolve({} as any);
        }),
    );
    vi.spyOn(useChatStore, 'getState').mockReturnValue({
      refreshTopic: vi.fn().mockResolvedValue(undefined),
    } as any);
    store.setState({ scheduledSendAt: '2026-12-13T09:00:00.000Z' });

    const pending = store.getState().commitScheduledSend('hello', [{ id: 'file-1' }], {
      agentId: 'agent-a',
      runAt: '2026-12-13T09:00:00.000Z',
    });
    store.setState({
      context: { agentId: 'agent-b', threadId: null, topicId: null },
      scheduledSendAt: '2026-12-13T10:00:00.000Z',
    });
    resolveRequest();

    await expect(pending).resolves.toBe(true);
    expect(scheduleAgentRun).toHaveBeenCalledWith({
      agentId: 'agent-a',
      fileIds: ['file-1'],
      prompt: 'hello',
      runAt: '2026-12-13T09:00:00.000Z',
    });
    expect(store.getState().scheduledSendAt).toBe('2026-12-13T10:00:00.000Z');
  });

  it('disarms the time it scheduled', async () => {
    const store = createStore({ context: { agentId: 'agent-a', threadId: null, topicId: null } });
    vi.spyOn(aiAgentService, 'scheduleAgentRun').mockResolvedValue({} as any);
    vi.spyOn(useChatStore, 'getState').mockReturnValue({
      refreshTopic: vi.fn().mockResolvedValue(undefined),
    } as any);
    store.setState({ scheduledSendAt: '2026-12-13T09:00:00.000Z' });

    await expect(store.getState().commitScheduledSend('hello')).resolves.toBe(true);
    expect(store.getState().scheduledSendAt).toBeUndefined();
  });
});

describe('dismissIdleCacheNotice', () => {
  it('keeps earlier closed notices closed when the user switches back to their cause', () => {
    const store = createStore({ context: { agentId: 'agent', threadId: null, topicId: null } });

    act(() => {
      store.getState().dismissIdleCacheNotice('reply-1:expired');
      store.getState().dismissIdleCacheNotice('reply-1:modelChanged');
    });

    expect(store.getState().dismissedIdleCacheNoticeKeys).toEqual([
      'reply-1:expired',
      'reply-1:modelChanged',
    ]);
  });

  it('remembers only the latest 20 closed notices', () => {
    const store = createStore({ context: { agentId: 'agent', threadId: null, topicId: null } });

    act(() => {
      for (let i = 0; i < 25; i++) store.getState().dismissIdleCacheNotice(`reply-${i}:expired`);
    });

    const keys = store.getState().dismissedIdleCacheNoticeKeys;
    expect(keys).toHaveLength(20);
    expect(keys.at(-1)).toBe('reply-24:expired');
  });
});
