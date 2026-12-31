import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { QueuedMessage } from '@/store/chat/slices/operation/types';
import { useChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import PendingSteers from './index';

const mocks = vi.hoisted(() => ({
  canUseResource: true,
  reclaimLocalSteer: vi.fn(),
  sendQueuedMessagesNow: vi.fn(),
  withdrawLocalSteer: vi.fn(),
}));
vi.mock('@/store/chat/slices/agentRun/actions/transports/hetero/localSteer', () => ({
  reclaimLocalSteer: mocks.reclaimLocalSteer,
  withdrawLocalSteer: mocks.withdrawLocalSteer,
}));
vi.mock('@/store/chat/slices/agentRun/actions/lifecycle/sendQueuedNow', () => ({
  sendQueuedMessagesNow: mocks.sendQueuedMessagesNow,
}));

const context = { agentId: 'agt-1', topicId: 'tpc-1' };
const key = messageMapKey(context);

vi.mock('../../../hooks/useConversationResourceAccess', () => ({
  useConversationResourceAccess: () => ({ canUseResource: mocks.canUseResource }),
}));
vi.mock('../../../store', () => ({
  useConversationStore: (selector: (s: unknown) => unknown) => selector({ context, editor: null }),
}));
vi.mock('../../../Messages/User/components/MessageContent', () => ({
  default: ({ content }: { content: string }) => <p>{content}</p>,
}));
vi.mock('../../../ChatItem', () => ({
  ChatItem: ({ actionAddon, children }: any) => (
    <div>
      {children}
      {actionAddon}
    </div>
  ),
}));

const queued = (id: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({
  content: id,
  createdAt: Number(id.slice(1)),
  id,
  interruptMode: 'soft',
  serverDelivery: 'server',
  ...extra,
});
const setQueue = (...messages: QueuedMessage[]) =>
  act(() => {
    useChatStore.setState({ queuedMessages: { [key]: messages } });
  });
const sendNow = () => screen.queryByText('pendingSteer.sendNow');

describe('PendingSteers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.canUseResource = true;
    useChatStore.setState(useChatStore.getInitialState());
    act(() => {
      useChatStore.getState().startOperation({
        context,
        metadata: { heteroType: 'claude-code', liveSteer: true, startTime: 1 },
        type: 'execServerAgentRuntime',
      });
    });
  });

  it('offers Send now once, for all that wait, and says it is stopping the run', async () => {
    const sending = Promise.withResolvers<'sent'>();
    mocks.sendQueuedMessagesNow.mockReturnValue(sending.promise);
    setQueue(queued('q1', { serverDelivering: true }), queued('q2'));
    render(<PendingSteers />);

    expect(screen.getAllByText('pendingSteer.hint')).toHaveLength(1);
    fireEvent.click(sendNow()!);

    expect(mocks.sendQueuedMessagesNow.mock.calls[0][0].msgs.map((m: any) => m.id)).toEqual([
      'q1',
      'q2',
    ]);
    expect(screen.getByText('pendingSteer.stopping')).toBeTruthy();
    expect(sendNow()).toBeNull();

    // The send resolves when the run it starts ends; the next one need not wait for that.
    act(() => mocks.sendQueuedMessagesNow.mock.calls[0][0].onAccepted());
    expect(useChatStore.getState().sendingNow).toEqual({});
    await act(async () => sending.resolve('sent'));
  });

  it('goes back to waiting when the run cannot be stopped', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.sendQueuedMessagesNow.mockRejectedValue(new Error('device unreachable'));
    setQueue(queued('q1'));
    render(<PendingSteers />);

    await act(async () => fireEvent.click(sendNow()!));

    expect(sendNow()).toBeTruthy();
    expect(screen.queryByText('pendingSteer.stopping')).toBeNull();
  });

  // A local session holds the message itself: withdrawn from the queue alone,
  // the stopped run would give it back and it would be sent twice.
  it('takes a local steer back from its session, before and after the stop', async () => {
    mocks.sendQueuedMessagesNow.mockResolvedValue('sent');
    const steer = queued('q1', { localSteer: 'delivering', serverDelivery: undefined });
    setQueue(steer);
    render(<PendingSteers />);
    await act(async () => fireEvent.click(sendNow()!));
    const { withdraw } = mocks.sendQueuedMessagesNow.mock.calls[0][0];

    await withdraw(steer, false);
    expect(mocks.withdrawLocalSteer).toHaveBeenCalledWith('q1');
    expect(mocks.reclaimLocalSteer).not.toHaveBeenCalled();
    await withdraw(steer, true);
    expect(mocks.reclaimLocalSteer).toHaveBeenCalledWith('q1');
  });

  it('deletes one handed to a server Claude Code run through its session', async () => {
    const withdrawQueuedMessage = vi.fn().mockResolvedValue(true);
    act(() => useChatStore.setState({ withdrawQueuedMessage }));
    setQueue(queued('q1', { serverDelivering: true }));
    render(<PendingSteers />);

    await act(async () => fireEvent.click(screen.getAllByRole('button')[1]));

    expect(withdrawQueuedMessage).toHaveBeenCalledWith(key, 'q1', { cancelDelivery: true });
  });

  it('shows the message without actions to a viewer who cannot send', () => {
    mocks.canUseResource = false;
    setQueue(queued('q1'));
    render(<PendingSteers />);

    expect(screen.getByText('q1')).toBeTruthy();
    expect(sendNow()).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
