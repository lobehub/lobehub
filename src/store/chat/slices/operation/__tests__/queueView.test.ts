import type { UIChatMessage } from '@lobechat/types';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { LANDING_TIMEOUT_MS } from '../actions';
import { selectQueueView } from '../queueView';
import type { QueuedMessage } from '../types';

const context = { agentId: 'agt-1', topicId: 'tpc-1' };
const key = messageMapKey(context);
const store = () => useChatStore.getState();

const queued = (id: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({
  content: id,
  createdAt: Number(id.slice(1)),
  id,
  interruptMode: 'soft',
  serverDelivery: 'server',
  ...extra,
});
const enqueue = (...messages: QueuedMessage[]) =>
  act(() => {
    for (const message of messages) store().enqueueMessage(key, message);
  });
const startRun = (heteroType: string | null = null, liveSteer?: boolean) => {
  let operationId = '';
  act(() => {
    ({ operationId } = store().startOperation({
      context,
      metadata: { heteroType: heteroType as any, liveSteer, startTime: 1 },
      type: 'execServerAgentRuntime',
    }));
  });
  return operationId;
};
const setMessages = (...messages: Partial<UIChatMessage>[]) =>
  act(() => {
    useChatStore.setState({ dbMessagesMap: { [key]: messages as UIChatMessage[] } });
  });
const view = () => {
  const { pending, tray } = selectQueueView(context, 'steer')(store());
  return {
    pending: pending.map(({ message, state }) => `${message.content}:${state}`),
    tray: tray.map((message) => message.id),
  };
};

describe('selectQueueView', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useChatStore.setState(useChatStore.getInitialState());
    setMessages({ content: 'working', createdAt: 0, id: 'a1', role: 'assistant' });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows what joins the running turn in the conversation, the rest in the tray', () => {
    startRun();
    enqueue(queued('q1'), queued('q2', { followUpMode: 'queue' }), queued('q3'));

    // The queue keeps its order: q3 waits behind the one sent to queue.
    expect(view()).toEqual({ pending: ['q1:waiting'], tray: ['q2', 'q3'] });
  });

  it('keeps a follow-up that needs a turn of its own in the tray', () => {
    startRun();
    enqueue(queued('q1', { files: ['f1'] }));

    expect(view()).toEqual({ pending: [], tray: ['q1'] });
  });

  it('keeps everything in the tray behind a run that takes nothing before it ends', () => {
    startRun('codex');
    enqueue(queued('q1'));

    expect(view()).toEqual({ pending: [], tray: ['q1'] });
  });

  it('puts what waits back in the tray once the user stops the run', () => {
    const operationId = startRun();
    enqueue(queued('q1'));
    act(() => void store().cancelOperation(operationId));

    expect(view()).toEqual({ pending: [], tray: ['q1'] });
  });

  it('offers Edit and Delete only on what can still be taken back', () => {
    startRun('claude-code', true);
    enqueue(
      queued('q1', { serverDelivering: true }),
      queued('q2', { localSteer: 'delivering', serverDelivery: undefined }),
      queued('q3'),
    );

    const { pending } = selectQueueView(context, 'steer')(store());
    expect(pending.map((item) => item.withdrawable)).toEqual([true, false, true]);
  });

  // The queue is polled and the message arrives as an event, in either order.
  // The follow-up was in both places, or in neither, in between.
  it('shows a follow-up once when its message arrives before the queue says it is gone', () => {
    startRun();
    enqueue(queued('q1', { serverDelivering: true }));
    setMessages(
      { content: 'working', createdAt: 0, id: 'a1', role: 'assistant' },
      { content: 'q1', createdAt: 0, id: 'msg_1', role: 'user' },
    );

    expect(view()).toEqual({ pending: [], tray: [] });
  });

  it('keeps showing a follow-up that left the queue until its message arrives', () => {
    startRun();
    enqueue(queued('q1', { serverDelivering: true }));
    act(() => store().landQueuedMessage(key, 'q1'));
    expect(store().queuedMessages[key]).toEqual([]);
    expect(view()).toEqual({ pending: ['q1:landing'], tray: [] });

    setMessages(
      { content: 'working', createdAt: 0, id: 'a1', role: 'assistant' },
      { content: 'q1', createdAt: 0, id: 'msg_1', role: 'user' },
    );
    expect(view()).toEqual({ pending: [], tray: [] });
  });

  it('gives up on a message that never arrives', () => {
    startRun();
    enqueue(queued('q1'));
    act(() => store().landQueuedMessage(key, 'q1'));

    act(() => void vi.advanceTimersByTime(LANDING_TIMEOUT_MS));

    expect(view()).toEqual({ pending: [], tray: [] });
    expect(store().landingSteers).toEqual({});
  });

  it('does not take the message of a landed follow-up for one still queued with the same text', () => {
    startRun();
    enqueue(queued('q1', { content: 'continue' }), queued('q2', { content: 'continue' }));
    act(() => store().landQueuedMessage(key, 'q1'));
    setMessages(
      { content: 'working', createdAt: 0, id: 'a1', role: 'assistant' },
      { content: 'continue', createdAt: 0, id: 'msg_1', role: 'user' },
    );
    expect(view().pending).toEqual(['continue:waiting']);

    act(() => void vi.advanceTimersByTime(LANDING_TIMEOUT_MS * 2));
    expect(view().pending).toEqual(['continue:waiting']);
  });

  it('keeps what Send now takes in place, as one message, while it leaves the queue', () => {
    startRun();
    enqueue(queued('q1'), queued('q2'));
    act(() => store().setSendingNow(key, store().queuedMessages[key]));
    expect(view()).toEqual({ pending: ['q1\n\nq2:stopping'], tray: [] });

    act(() => store().removeQueuedMessage(key, 'q1'));
    expect(view()).toEqual({ pending: ['q1\n\nq2:stopping'], tray: [] });

    setMessages(
      { content: 'working', createdAt: 0, id: 'a1', role: 'assistant' },
      { content: 'q1\n\nq2', createdAt: 0, id: 'msg_1', role: 'user' },
    );
    expect(view()).toEqual({ pending: [], tray: [] });
  });
});
