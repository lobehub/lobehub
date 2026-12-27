import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { QueuedMessage } from '@/store/chat/slices/operation/types';
import { useChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import QueueTray from './QueueTray';

const { withdrawLocalSteer } = vi.hoisted(() => ({ withdrawLocalSteer: vi.fn() }));
vi.mock('@/store/chat/slices/agentRun/actions/transports/hetero/localSteer', () => ({
  withdrawLocalSteer,
}));

const context = { agentId: 'agt-1', topicId: 'tpc-1' };
const key = messageMapKey(context);

vi.mock('../hooks/useConversationResourceAccess', () => ({
  useConversationResourceAccess: () => ({ canUseResource: true }),
}));

vi.mock('../store', () => ({
  useConversationStore: (selector: (s: unknown) => unknown) => selector({ context, editor: null }),
}));

const serverQueued = (patch: Partial<QueuedMessage> = {}): QueuedMessage => ({
  content: 'next step please',
  createdAt: 1,
  id: 'q1',
  interruptMode: 'soft',
  serverDelivery: 'server',
  serverRequest: { agentId: 'agt-1', appContext: { topicId: 'tpc-1' }, prompt: 'next' },
  ...patch,
});

const setQueue = (messages: QueuedMessage[]) =>
  act(() => {
    useChatStore.setState({ queuedMessages: { [key]: messages } });
  });

const actionLabels = ['inputQueue.edit', 'inputQueue.sendNow', 'inputQueue.delete'];

const startClaudeCodeServerRun = () =>
  act(() => {
    useChatStore.getState().startOperation({
      context,
      metadata: { heteroType: 'claude-code', startTime: 1000 },
      type: 'execServerAgentRuntime',
    });
  });

describe('QueueTray', () => {
  beforeEach(() => {
    useChatStore.setState(useChatStore.getInitialState());
    withdrawLocalSteer.mockReset();
  });

  // ROOT CAUSE:
  //
  // A follow-up a live run already took (typed into a Claude Code session the
  // agent had not read yet) kept the waiting caption and its actions; each
  // click answered "Already sent to the agent" while the row stayed.
  //
  // Before: the row ignored the server's `delivering` state.
  // After: it says it is with the agent and offers nothing until given back.
  it('shows a follow-up a run already took as with the agent, without actions', () => {
    setQueue([serverQueued({ serverDelivering: true })]);
    render(<QueueTray />);

    expect(screen.getAllByText('inputQueue.deliveringHint').length).toBeGreaterThan(0);
    expect(screen.queryByText('inputQueue.steerHint')).toBeNull();
    for (const label of actionLabels) expect(screen.queryByLabelText(label)).toBeNull();
  });

  it('offers the actions again once the server gives it back', () => {
    setQueue([serverQueued({ serverDelivering: true })]);
    render(<QueueTray />);

    setQueue([serverQueued()]);

    expect(screen.getAllByText('inputQueue.steerHint').length).toBeGreaterThan(0);
    expect(screen.queryByText('inputQueue.deliveringHint')).toBeNull();
    for (const label of actionLabels) expect(screen.getByLabelText(label)).toBeTruthy();
  });

  it('counts only waiting rows in the merged hint and keeps their actions', () => {
    setQueue([serverQueued({ serverDelivering: true }), serverQueued({ id: 'q2' })]);
    render(<QueueTray />);

    // One waiting row: it sends on its own, not merged with the delivering one.
    expect(screen.getAllByText('inputQueue.steerHint').length).toBeGreaterThan(0);
    expect(screen.queryByText('inputQueue.steerMergeHint')).toBeNull();
    for (const label of actionLabels) expect(screen.getAllByLabelText(label)).toHaveLength(1);
  });

  it('says what each row does when one was sent the other way (Cmd/Ctrl+Enter)', () => {
    setQueue([
      serverQueued(),
      serverQueued({ followUpMode: 'queue', id: 'q2' }),
      serverQueued({ followUpMode: 'queue', id: 'q3' }),
    ]);
    render(<QueueTray />);

    // The setting is Steer: the unmarked row joins the run, the two sent to queue wait.
    expect(screen.getAllByText('inputQueue.steerHint')).toHaveLength(1);
    expect(screen.getAllByText('inputQueue.queuedOneByOneHint')).toHaveLength(2);
  });

  it('says a row behind one sent to queue waits too, as the queue keeps its order', () => {
    setQueue([serverQueued({ followUpMode: 'queue' }), serverQueued({ id: 'q2' })]);
    render(<QueueTray />);

    expect(screen.queryByText('inputQueue.steerHint')).toBeNull();
    expect(screen.getAllByText('inputQueue.queuedOneByOneHint')).toHaveLength(2);
  });

  it('lets a follow-up handed to a server Claude Code run be edited or deleted until read', async () => {
    const withdrawQueuedMessage = vi.fn().mockResolvedValue(true);
    act(() => useChatStore.setState({ withdrawQueuedMessage }));
    startClaudeCodeServerRun();
    setQueue([serverQueued({ serverDelivering: true })]);
    render(<QueueTray />);

    expect(screen.getAllByText('inputQueue.deliveringHint').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('inputQueue.edit')).toBeTruthy();
    expect(screen.queryByLabelText('inputQueue.sendNow')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByLabelText('inputQueue.delete'));
    });
    expect(withdrawQueuedMessage).toHaveBeenCalledWith(key, 'q1', { cancelDelivery: true });
  });

  it('takes a local Claude Code steer back through the session', async () => {
    withdrawLocalSteer.mockResolvedValue(true);
    setQueue([
      serverQueued({
        localSteer: 'delivering',
        localSteerWithdrawable: true,
        serverDelivery: undefined,
        serverRequest: undefined,
      }),
    ]);
    render(<QueueTray />);

    expect(screen.queryByLabelText('inputQueue.sendNow')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByLabelText('inputQueue.delete'));
    });
    expect(withdrawLocalSteer).toHaveBeenCalledWith('q1');
  });

  it('offers nothing on a local steer the agent cannot take back', () => {
    setQueue([
      serverQueued({
        localSteer: 'delivering',
        serverDelivery: undefined,
        serverRequest: undefined,
      }),
    ]);
    render(<QueueTray />);

    for (const label of actionLabels) expect(screen.queryByLabelText(label)).toBeNull();
  });
});
