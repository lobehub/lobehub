import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { QueuedMessage } from '@/store/chat/slices/operation/types';
import { useChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { useUserStore } from '@/store/user';

import { VLIST_CLASS_NAME } from '../ChatList/constants';
import { animateSteerBubble } from '../utils/steerTransition';
import * as deletion from './dissolveQueueRow';
import QueueTray from './QueueTray';

const context = { agentId: 'agt-1', topicId: 'tpc-1' };
const key = messageMapKey(context);
const getScrollElement = vi.fn<() => HTMLElement | null>();

vi.mock('../hooks/useConversationResourceAccess', () => ({
  useConversationResourceAccess: () => ({ canUseResource: true }),
}));

vi.mock('../store', () => ({
  useConversationStore: (selector: (s: unknown) => unknown) =>
    selector({ context, editor: null, virtuaScrollMethods: { getScrollElement } }),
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

  it('moves the clicked tray item into its optimistic bubble while the running agent stops', async () => {
    const list = document.createElement('div');
    list.className = VLIST_CLASS_NAME;
    getScrollElement.mockReturnValue(list);
    const stopped = Promise.withResolvers<boolean>();
    const sendMessage = vi.fn(async ({ onMessageAccepted }) => onMessageAccepted());
    useChatStore.getState().startOperation({ context, type: 'execAgentRuntime' });
    useChatStore.setState({
      cancelOperation: vi.fn(() => stopped.promise),
      sendMessage,
      withdrawQueuedMessage: vi.fn(async () => true),
    });
    setQueue([serverQueued({ followUpMode: 'queue' })]);
    render(<QueueTray />);
    await act(async () => {
      fireEvent.click(screen.getByLabelText('inputQueue.sendNow'));
    });

    expect(screen.queryByLabelText('inputQueue.sendNow')).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
    const preview = useChatStore.getState().dbMessagesMap[key].at(-1)!;
    const node = document.createElement('div');
    node.dataset.messageId = preview.id;
    const animate = vi.fn(() => ({}));
    Object.assign(node, { animate });
    list.append(node);
    animateSteerBubble(node);
    expect(animate).toHaveBeenCalledOnce();

    await act(async () => {
      stopped.resolve(true);
    });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ optimisticUserMessageId: preview.id }),
    );
  });

  it('keeps the other rows in place when sending the middle item, then sends each remaining item once', async () => {
    const stopped = Promise.withResolvers<boolean>();
    const sendMessage = vi.fn(async ({ onMessageAccepted }) => onMessageAccepted());
    useChatStore.getState().startOperation({ context, type: 'execAgentRuntime' });
    useChatStore.setState({ cancelOperation: () => stopped.promise, sendMessage });
    const buttons = () => screen.queryAllByLabelText('inputQueue.sendNow');
    const queue = ['first', 'middle', 'last'].map((content): QueuedMessage => ({
      content,
      createdAt: Date.now(),
      followUpMode: 'queue',
      id: content,
      interruptMode: 'soft',
    }));
    setQueue(queue);
    render(<QueueTray />);
    const [first, middle, last] = buttons();
    await act(async () => {
      fireEvent.click(middle);
    });

    expect(buttons()).toHaveLength(2);
    expect(buttons()[0]).toBe(first);
    expect(buttons()[1]).toBe(last);
    expect(screen.queryByText('middle')).toBeNull();
    expect(first).toBeDisabled();
    expect(last).toBeDisabled();
    expect(sendMessage).not.toHaveBeenCalled();

    await act(async () => {
      stopped.resolve(true);
    });
    for (const button of [first, last]) {
      await act(async () => {
        fireEvent.click(button);
      });
    }
    expect(buttons()).toHaveLength(0);
    expect(sendMessage.mock.calls.map(([request]) => request.message)).toEqual([
      'middle',
      'first',
      'last',
    ]);
  });

  it('holds the last non-interactive row until the confirmed deletion has dissolved', async () => {
    const finished = Promise.withResolvers<void>();
    using dissolve = vi.spyOn(deletion, 'dissolveQueueRow').mockReturnValue(finished.promise);
    setQueue([serverQueued({ followUpMode: 'queue', serverDelivery: undefined })]);
    render(<QueueTray />);
    const button = screen.getByLabelText('inputQueue.delete');
    await act(async () => {
      fireEvent.click(button);
    });

    expect(dissolve).toHaveBeenCalledOnce();
    expect(useChatStore.getState().queuedMessages[key] ?? []).toHaveLength(0);
    expect(button).toBeDisabled();
    expect(screen.getByLabelText('inputQueue.sendNow')).toBeDisabled();
    await act(async () => {
      finished.resolve();
    });
    expect(screen.queryByLabelText('inputQueue.delete')).toBeNull();
  });

  it('does not dissolve a row when withdrawal is refused', async () => {
    using dissolve = vi.spyOn(deletion, 'dissolveQueueRow');
    useChatStore.setState({ withdrawQueuedMessage: async () => false });
    setQueue([serverQueued({ followUpMode: 'queue' })]);
    render(<QueueTray />);
    const button = screen.getByLabelText('inputQueue.delete');
    await act(async () => {
      fireEvent.click(button);
    });

    expect(dissolve).not.toHaveBeenCalled();
    expect(screen.getByLabelText('inputQueue.delete')).toBe(button);
    expect(button).toBeEnabled();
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

  it('omits the unsupported hint while a runtime-dependent run has not reported steer capability yet', () => {
    useChatStore.getState().startOperation({
      context,
      metadata: { heteroType: 'codex' },
      type: 'execServerAgentRuntime',
    });
    setQueue([serverQueued()]);
    render(<QueueTray />);

    expect(screen.queryByText('inputQueue.steerUnsupportedHint')).toBeNull();
    expect(screen.queryByText('inputQueue.steerRestartHint')).toBeNull();
  });

  it('shows the restart hint for an unsteerable run when restartUnsteerableRun is enabled', () => {
    useUserStore.setState((state) => ({
      settings: {
        ...state.settings,
        general: { ...state.settings.general, restartUnsteerableRun: true },
      },
    }));
    useChatStore.getState().startOperation({
      context,
      metadata: { heteroType: 'opencode', steerUnsupported: true },
      type: 'execServerAgentRuntime',
    });
    setQueue([serverQueued()]);
    render(<QueueTray />);

    expect(screen.getAllByText('inputQueue.steerRestartHint').length).toBeGreaterThan(0);
    expect(screen.queryByText('inputQueue.steerUnsupportedHint')).toBeNull();

    useUserStore.setState((state) => ({
      settings: {
        ...state.settings,
        general: { ...state.settings.general, restartUnsteerableRun: false },
      },
    }));
  });

  it('marks rows behind an attachment on a steerable local CLI run as waiting for run end', () => {
    useChatStore.getState().startOperation({
      context,
      metadata: { heterogeneousType: 'claude-code', liveSteer: true },
      type: 'execHeterogeneousAgent',
    });
    setQueue([
      serverQueued({ files: ['f1'], id: 'q1', serverDelivery: undefined }),
      serverQueued({ id: 'q2', serverDelivery: undefined }),
    ]);
    render(<QueueTray />);

    expect(screen.queryByText('inputQueue.steerHint')).toBeNull();
    expect(screen.queryByText('inputQueue.steerMergeHint')).toBeNull();
    expect(screen.getAllByText('inputQueue.queuedRunEndHint')).toHaveLength(2);
  });
});
