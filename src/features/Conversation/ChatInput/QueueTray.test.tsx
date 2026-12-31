import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { QueuedMessage } from '@/store/chat/slices/operation/types';
import { useChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import QueueTray from './QueueTray';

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

describe('QueueTray', () => {
  beforeEach(() => {
    useChatStore.setState(useChatStore.getInitialState());
  });

  it('leaves a follow-up a run already took to the conversation until it is given back', () => {
    setQueue([serverQueued({ serverDelivering: true })]);
    render(<QueueTray />);
    for (const label of actionLabels) expect(screen.queryByLabelText(label)).toBeNull();

    setQueue([serverQueued()]);

    expect(screen.getAllByText('inputQueue.steerHint').length).toBeGreaterThan(0);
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
});
