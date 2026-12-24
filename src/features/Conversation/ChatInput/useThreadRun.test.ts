import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatStore } from '@/store/chat';

import { useThreadRun } from './useThreadRun';

const { reconnect, threadRun } = vi.hoisted(() => ({ reconnect: vi.fn(), threadRun: vi.fn() }));
vi.mock('@/services/agentLoop', () => ({ createLoopClient: () => ({ threadRun }) }));
vi.mock('@/hooks/useGatewayReconnect', () => ({ useGatewayReconnect: reconnect }));
vi.mock('@/hooks/useLoopBinding', () => ({ useLoopBinding: () => true }));

const running = (operationId: string) => ({
  runningOperation: { agentId: 'agt', assistantMessageId: `msg-${operationId}`, operationId },
});
const followed = () => reconnect.mock.lastCall![1]?.operationId;
/** A run of the topic starts or ends. */
const change = (at: number) =>
  act(() =>
    useChatStore.setState({ gatewayFeed: { op: { at, meta: { topicId: 'tpc' } } } as never }),
  );

describe('useThreadRun', () => {
  beforeEach(() => {
    reconnect.mockClear();
    threadRun.mockReset();
    useChatStore.setState({ gatewayConnections: {}, gatewayFeed: {} });
  });

  it('follows the run of a thread, and never one an older answer named', async () => {
    threadRun.mockResolvedValueOnce(running('first'));
    renderHook(() => useThreadRun({ agentId: 'agt', threadId: 'thd-1', topicId: 'tpc' }));
    await waitFor(() => expect(followed()).toBe('first'));
    expect(threadRun).toHaveBeenCalledExactlyOnceWith({ threadId: 'thd-1', topicId: 'tpc' });

    let answer!: (value: unknown) => void;
    threadRun.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    change(1);
    expect(followed()).toBeUndefined();
    await waitFor(() => expect(threadRun).toHaveBeenCalledTimes(2));
    await act(async () => answer(running('second')));
    await waitFor(() => expect(followed()).toBe('second'));
  });

  it('leaves the run of another agent alone', async () => {
    threadRun.mockResolvedValue(running('other'));
    renderHook(() => useThreadRun({ agentId: 'agt-2', threadId: 'thd-2', topicId: 'tpc' }));
    await waitFor(() => expect(threadRun).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(followed()).toBeUndefined();
  });

  it('asks nothing for the main branch or a shared agent', () => {
    renderHook(() => useThreadRun({ agentId: 'agt', topicId: 'tpc' }));
    renderHook(() =>
      useThreadRun({ agentId: 'agt', agentShareId: 'shr', threadId: 'thd-3', topicId: 'tpc' }),
    );
    expect(threadRun).not.toHaveBeenCalled();
  });
});
