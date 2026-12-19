import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatStore } from '@/store/chat/store';

import { followQueuedTurn } from './loopSession';

const workspace = vi.hoisted(() => vi.fn(() => 'workspace'));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  getActiveWorkspaceId: workspace,
}));
vi.mock('./loopSubscription', () => ({ LoopSubscription: vi.fn() }));
vi.mock('./loopBrowserActions', () => ({ bindBrowserActions: vi.fn() }));

const setup = () => {
  const view = vi
    .fn()
    .mockResolvedValue({ operationId: 'first', scope: 'owner', successorTurnId: 'next' });
  const running = { engine: 'go-v1', operationId: 'next', turnId: 'next', threadId: 'branch' };
  const refreshTopicDetail = vi.fn().mockResolvedValue({ metadata: { runningOperation: running } });
  const reconnectToGatewayOperation = vi.fn();
  const refreshMessages = vi.fn();
  const store = {
    activeTopicId: 'topic',
    refreshTopicDetail,
    refreshMessages,
    reconnectToGatewayOperation,
  };
  const start = (successor?: string) =>
    followQueuedTurn(
      () => store as unknown as ChatStore,
      {
        client: { view } as unknown as Parameters<typeof followQueuedTurn>[1]['client'],
        operationId: 'first',
        topicId: 'topic',
      },
      { agentId: 'agent', threadId: 'branch' },
      'workspace',
      successor,
    );
  return { start, store, view, running };
};

describe('post-completion handoff', () => {
  beforeEach(() => {
    workspace.mockReturnValue('workspace');
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it('waits for a durable successor marker before reconnecting once', async () => {
    const { start, view, store, running } = setup();
    view.mockResolvedValueOnce({ operationId: 'first', scope: 'owner', pendingFollowUp: true });
    store.refreshTopicDetail.mockResolvedValueOnce({
      metadata: { lastSettledOperationId: 'first' },
    });
    const done = start();
    await vi.runAllTimersAsync();
    await done;
    expect(view).toHaveBeenCalledTimes(2);
    expect(store.refreshTopicDetail).toHaveBeenCalledTimes(2);
    expect(store.refreshMessages).toHaveBeenCalledOnce();
    expect(store.reconnectToGatewayOperation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ...running, topicId: 'topic', agentId: 'agent' }),
    );
  });
  it('refreshes history without opening a socket for an already settled successor', async () => {
    const { start, view, store } = setup();
    store.refreshTopicDetail.mockResolvedValue({ metadata: { lastSettledOperationId: 'next' } });
    const done = start('next');
    await vi.runAllTimersAsync();
    await done;
    expect(view).not.toHaveBeenCalled();
    expect(store.refreshMessages).toHaveBeenCalledOnce();
    expect(store.reconnectToGatewayOperation).not.toHaveBeenCalled();
  });
  it.each([
    'navigation',
    'workspace',
    'branch',
    'scope',
    'operation',
    'engine',
    'unrelated',
  ] as const)('rejects a stale %s during handoff', async (reason) => {
    const { start, view, store, running } = setup();
    const done = start();
    if (reason === 'navigation') store.activeTopicId = 'other';
    if (reason === 'workspace') workspace.mockReturnValue('other');
    if (reason === 'branch') running.threadId = 'other';
    if (reason === 'engine') running.engine = 'legacy';
    if (reason === 'scope')
      view.mockResolvedValue({ scope: 'workspace', operationId: 'first', successorTurnId: 'next' });
    if (reason === 'operation')
      view.mockResolvedValue({ scope: 'owner', operationId: 'other', successorTurnId: 'next' });
    if (reason === 'unrelated') running.turnId = 'other';
    await vi.runAllTimersAsync();
    await done;
    expect(store.reconnectToGatewayOperation).not.toHaveBeenCalled();
    if (['navigation', 'workspace'].includes(reason)) expect(view).not.toHaveBeenCalled();
  });
  it('waits for a delayed pending successor without holding a live socket', async () => {
    const { start, view, store } = setup();
    for (let n = 0; n < 5; n++)
      view.mockResolvedValueOnce({ operationId: 'first', scope: 'owner', pendingFollowUp: true });
    const done = start();
    await vi.runAllTimersAsync();
    await done;
    expect(store.reconnectToGatewayOperation).toHaveBeenCalledOnce();
    expect(view).toHaveBeenCalledTimes(6);
  });
  it('stops immediately if an authoritative reply has no queued input', async () => {
    const { start, view, store } = setup();
    view.mockResolvedValue({ operationId: 'first', scope: 'owner', pendingFollowUp: false });
    const done = start();
    await vi.runAllTimersAsync();
    await done;
    expect(view).toHaveBeenCalledOnce();
    expect(store.refreshTopicDetail).not.toHaveBeenCalled();
  });
  it('stops reading the host after the bounded handoff window', async () => {
    const { start, view, store } = setup();
    view.mockResolvedValue({ operationId: 'first', scope: 'owner' });
    const done = start();
    await vi.runAllTimersAsync();
    await done;
    expect(view).toHaveBeenCalledTimes(7);
    expect(store.refreshTopicDetail).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
