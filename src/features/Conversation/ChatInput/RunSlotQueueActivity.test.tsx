import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import RunSlotQueueActivity from './RunSlotQueueActivity';

const {
  cancelQueuedRun,
  removeMessage,
  saveDraft,
  toastError,
  toastInfo,
  toastSuccess,
  useAgentMetaMock,
  useScheduledRunWatchMock,
  conversationState,
} = vi.hoisted(() => ({
  cancelQueuedRun: vi.fn(),
  conversationState: {
    context: { agentId: 'agt-1', threadId: undefined as string | undefined, topicId: 'tpc-1' },
    dbMessages: [] as any[],
    deleteMessage: vi.fn(),
    editor: {
      focus: vi.fn(),
      getJSONState: vi.fn(() => ({ root: { children: [] } })),
      setDocument: vi.fn(),
      setJSONState: vi.fn(),
    },
    updateInputMessage: vi.fn(),
  },
  removeMessage: vi.fn(),
  saveDraft: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastSuccess: vi.fn(),
  useAgentMetaMock: vi.fn(() => ({ avatar: '🤖', backgroundColor: '#111', title: 'Lobe AI' })),
  useScheduledRunWatchMock: vi.fn(),
}));

vi.mock('@lobehub/ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    toast: {
      error: toastError,
      info: toastInfo,
      success: toastSuccess,
    },
  };
});

vi.mock('@/components/AgentAvatar', () => ({
  default: ({ name, size }: { name?: string; size?: number }) => (
    <span data-size={size} data-testid={'agent-avatar'}>
      {name}
    </span>
  ),
}));

vi.mock('@/features/ChatInput/draftStorage', () => ({
  saveDraft,
}));

vi.mock('@/hooks/useScheduledRunWatch', () => ({
  useScheduledRunWatch: useScheduledRunWatchMock,
}));

vi.mock('@/services/aiAgent', () => ({
  aiAgentService: {
    cancelQueuedRun,
  },
}));

vi.mock('@/services/message', () => ({
  messageService: {
    removeMessage,
  },
}));

vi.mock('../hooks/useAgentMeta', () => ({
  useAgentMeta: useAgentMetaMock,
}));

vi.mock('../store', () => ({
  useConversationStore: (selector: (s: typeof conversationState) => unknown) =>
    selector(conversationState),
  useConversationStoreApi: () => ({
    getState: () => conversationState,
  }),
}));

const seedScheduledTopic = (
  scheduledRun: Record<string, unknown> | undefined,
  status: 'active' | 'scheduled' = 'scheduled',
  extraMetadata: Record<string, unknown> = {},
) => {
  act(() => {
    useChatStore.setState({
      activeAgentId: 'agt-1',
      topicDataMap: {
        'agt-1': {
          currentPage: 0,
          hasMore: false,
          items: [
            {
              createdAt: 1,
              id: 'tpc-1',
              metadata: {
                ...(scheduledRun ? { scheduledRun } : {}),
                ...extraMetadata,
              },
              status,
              title: 'Queued topic',
              updatedAt: 1,
            } as any,
          ],
          pageSize: 20,
          total: 1,
        },
      },
    });
  });
};

describe('RunSlotQueueActivity', () => {
  beforeEach(() => {
    useChatStore.setState(useChatStore.getInitialState());
    cancelQueuedRun.mockReset();
    removeMessage.mockReset();
    saveDraft.mockReset();
    toastError.mockReset();
    toastInfo.mockReset();
    toastSuccess.mockReset();
    useScheduledRunWatchMock.mockReset();
    useAgentMetaMock.mockReturnValue({ avatar: '🤖', backgroundColor: '#111', title: 'Lobe AI' });
    conversationState.context = { agentId: 'agt-1', threadId: undefined, topicId: 'tpc-1' };
    conversationState.dbMessages = [];
    conversationState.deleteMessage.mockReset();
    conversationState.editor.focus.mockReset();
    conversationState.editor.setDocument.mockReset();
    conversationState.editor.setJSONState.mockReset();
    conversationState.updateInputMessage.mockReset();
  });

  it('renders nothing when the topic is not waiting on a run slot', () => {
    seedScheduledTopic({
      kind: 'delayed_start',
      runAt: '2026-12-30T12:00:00Z',
      userMessageId: 'm1',
    });
    const { container } = render(<RunSlotQueueActivity />);
    expect(container.firstChild).toBeNull();
  });

  it('renders nothing inside an isolation thread even if the parent topic is queued', () => {
    conversationState.context = { agentId: 'agt-1', threadId: 'thd-1', topicId: 'tpc-1' };
    seedScheduledTopic({ kind: 'waiting_run_slot', scope: 'personal', userMessageId: 'm1' });
    const { container } = render(<RunSlotQueueActivity />);
    expect(container.firstChild).toBeNull();
  });

  it('renders the attached queue tray with avatar, full/compact labels, and cancel button', () => {
    seedScheduledTopic({ kind: 'waiting_run_slot', scope: 'personal', userMessageId: 'm1' });
    conversationState.dbMessages = [{ content: 'Queued prompt', id: 'm1', role: 'user' }];
    render(<RunSlotQueueActivity />);

    expect(useScheduledRunWatchMock).toHaveBeenCalledWith('tpc-1');
    expect(screen.getByTestId('agent-avatar').getAttribute('data-size')).toBe('16');
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-label')).toBe(
      'Lobe AI · input.concurrencyLimit.queuedPersonal',
    );
    expect(status.textContent).toContain('Lobe AI · input.concurrencyLimit.queuedPersonal');
    expect(status.textContent).toContain('Lobe AI · input.concurrencyLimit.queuedPersonalShort');
    const cancelBtn = screen.getByRole('button', { name: 'input.concurrencyLimit.cancelQueue' });
    expect(cancelBtn).toBeTruthy();
    expect(cancelBtn).toHaveProperty('disabled', false);
  });

  it('hides itself and reconciles stale topic state when a live operation is already running', async () => {
    const syncScheduledTopicRun = vi.fn().mockResolvedValue(true);
    seedScheduledTopic({ kind: 'waiting_run_slot', scope: 'personal', userMessageId: 'm1' });
    act(() => {
      useChatStore.setState({ syncScheduledTopicRun });
      useChatStore.getState().startOperation({
        context: conversationState.context,
        type: 'execServerAgentRuntime',
      });
    });

    const { container } = render(<RunSlotQueueActivity />);
    expect(container.firstChild).toBeNull();
    await waitFor(() => {
      expect(syncScheduledTopicRun).toHaveBeenCalledWith('tpc-1');
    });
  });

  it('hides itself when topic metadata already carries a runningOperation marker', async () => {
    const syncScheduledTopicRun = vi.fn().mockResolvedValue(true);
    seedScheduledTopic(
      { kind: 'waiting_run_slot', scope: 'personal', userMessageId: 'm1' },
      'scheduled',
      { runningOperation: { assistantMessageId: 'a1', operationId: 'op-1' } },
    );
    act(() => {
      useChatStore.setState({ syncScheduledTopicRun });
    });
    const { container } = render(<RunSlotQueueActivity />);
    expect(container.firstChild).toBeNull();
    await waitFor(() => {
      expect(syncScheduledTopicRun).toHaveBeenCalledWith('tpc-1');
    });
  });

  it('disables cancel until the queued user message is loaded into dbMessages', () => {
    seedScheduledTopic({ kind: 'waiting_run_slot', scope: 'personal', userMessageId: 'm1' });
    conversationState.dbMessages = [];
    render(<RunSlotQueueActivity />);

    const cancelBtn = screen.getByRole('button', { name: 'input.concurrencyLimit.cancelQueue' });
    expect(cancelBtn).toHaveProperty('disabled', true);
    fireEvent.click(cancelBtn);
    expect(cancelQueuedRun).not.toHaveBeenCalled();
  });

  it('uses workspace copy for workspace-scoped queues and hides cancel once claimed', () => {
    seedScheduledTopic({
      claim: 'claim-1',
      kind: 'waiting_run_slot',
      scope: 'workspace',
      userMessageId: 'm1',
    });
    render(<RunSlotQueueActivity />);

    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-label')).toBe(
      'Lobe AI · input.concurrencyLimit.queuedWorkspace',
    );
    expect(status.textContent).toContain('Lobe AI · input.concurrencyLimit.queuedWorkspaceShort');
    expect(screen.queryByRole('button', { name: 'input.concurrencyLimit.cancelQueue' })).toBeNull();
  });

  it('cancels a single-message queued topic, restores the draft, and removes the topic', async () => {
    seedScheduledTopic({ kind: 'waiting_run_slot', scope: 'personal', userMessageId: 'm1' });
    conversationState.dbMessages = [{ content: 'Restore me', id: 'm1', role: 'user' }];
    cancelQueuedRun.mockResolvedValue({ status: 'cancelled', userMessageId: 'm1' });

    const removeTopic = vi.fn().mockResolvedValue(undefined);
    useChatStore.setState({ removeTopic });

    render(<RunSlotQueueActivity />);
    fireEvent.click(screen.getByRole('button', { name: 'input.concurrencyLimit.cancelQueue' }));

    await waitFor(() => {
      expect(cancelQueuedRun).toHaveBeenCalledWith('tpc-1');
      expect(conversationState.editor.setDocument).toHaveBeenCalledWith('markdown', 'Restore me');
      expect(saveDraft).toHaveBeenCalledWith(
        messageMapKey({ agentId: 'agt-1', threadId: undefined, topicId: null }),
        { root: { children: [] } },
      );
      expect(removeTopic).toHaveBeenCalledWith('tpc-1');
      expect(conversationState.updateInputMessage).toHaveBeenCalledWith('Restore me');
      expect(toastSuccess).toHaveBeenCalledWith('input.concurrencyLimit.cancelled');
    });
  });

  it('cancels a queued turn on an existing topic, patches topic metadata, and deletes the pending message', async () => {
    seedScheduledTopic({ kind: 'waiting_run_slot', scope: 'workspace', userMessageId: 'm2' });
    conversationState.dbMessages = [
      { content: 'Earlier message', id: 'm1', role: 'user' },
      { content: 'Queued follow-up', id: 'm2', role: 'user' },
    ];
    cancelQueuedRun.mockResolvedValue({ status: 'cancelled', userMessageId: 'm2' });

    const internal_dispatchTopic = vi.fn();
    const refreshTopic = vi.fn().mockResolvedValue(undefined);
    const refreshTopicDetail = vi.fn().mockResolvedValue(undefined);
    useChatStore.setState({ internal_dispatchTopic, refreshTopic, refreshTopicDetail });

    render(<RunSlotQueueActivity />);
    fireEvent.click(screen.getByRole('button', { name: 'input.concurrencyLimit.cancelQueue' }));

    await waitFor(() => {
      expect(conversationState.editor.setDocument).toHaveBeenCalledWith(
        'markdown',
        'Queued follow-up',
      );
      expect(conversationState.updateInputMessage).toHaveBeenCalledWith('Queued follow-up');
      expect(conversationState.editor.focus).toHaveBeenCalled();
      expect(internal_dispatchTopic).toHaveBeenCalledWith({
        id: 'tpc-1',
        type: 'updateTopic',
        value: {
          metadata: { scheduledRun: null },
          status: 'active',
        },
      });
      expect(conversationState.deleteMessage).toHaveBeenCalledWith('m2');
      expect(refreshTopic).toHaveBeenCalled();
      expect(refreshTopicDetail).toHaveBeenCalledWith('tpc-1', true);
      expect(toastSuccess).toHaveBeenCalledWith('input.concurrencyLimit.cancelled');
    });
  });

  it('hides the cancel button when readOnly is true', () => {
    seedScheduledTopic({ kind: 'waiting_run_slot', scope: 'personal', userMessageId: 'm1' });
    render(<RunSlotQueueActivity readOnly />);

    expect(screen.getByRole('status').getAttribute('aria-label')).toBe(
      'Lobe AI · input.concurrencyLimit.queuedPersonal',
    );
    expect(screen.queryByRole('button', { name: 'input.concurrencyLimit.cancelQueue' })).toBeNull();
  });

  it('restores into a custom editor override and notifies onRestored when provided', async () => {
    seedScheduledTopic({ kind: 'waiting_run_slot', scope: 'workspace', userMessageId: 'm2' });
    conversationState.dbMessages = [
      { content: 'Earlier', id: 'm1', role: 'user' },
      { content: 'Drawer follow-up', id: 'm2', role: 'user' },
    ];
    cancelQueuedRun.mockResolvedValue({ status: 'cancelled', userMessageId: 'm2' });

    const customEditor = {
      focus: vi.fn(),
      getJSONState: vi.fn(() => ({ root: { children: [] } })),
      setDocument: vi.fn(),
      setJSONState: vi.fn(),
    };
    const onRestored = vi.fn();
    useChatStore.setState({
      internal_dispatchTopic: vi.fn(),
      refreshTopic: vi.fn().mockResolvedValue(undefined),
      refreshTopicDetail: vi.fn().mockResolvedValue(undefined),
    });

    render(<RunSlotQueueActivity editor={customEditor} onRestored={onRestored} />);
    fireEvent.click(screen.getByRole('button', { name: 'input.concurrencyLimit.cancelQueue' }));

    await waitFor(() => {
      expect(customEditor.setDocument).toHaveBeenCalledWith('markdown', 'Drawer follow-up');
      expect(conversationState.editor.setDocument).not.toHaveBeenCalled();
      expect(onRestored).toHaveBeenCalledWith(
        expect.objectContaining({ markdown: 'Drawer follow-up' }),
      );
    });
  });

  it('keeps cancellation cleanup scoped to the originating topic if the user switches topics mid-flight', async () => {
    seedScheduledTopic({ kind: 'waiting_run_slot', scope: 'personal', userMessageId: 'm1' });
    conversationState.dbMessages = [{ content: 'Topic A prompt', id: 'm1', role: 'user' }];

    let resolveCancel!: (value: { status: string; userMessageId: string }) => void;
    cancelQueuedRun.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCancel = resolve;
        }),
    );

    const removeTopic = vi.fn().mockResolvedValue(undefined);
    useChatStore.setState({ removeTopic });

    render(<RunSlotQueueActivity />);
    fireEvent.click(screen.getByRole('button', { name: 'input.concurrencyLimit.cancelQueue' }));

    // Simulate user navigating to Topic B before cancelQueuedRun resolves
    conversationState.context = { agentId: 'agt-1', threadId: undefined, topicId: 'tpc-2' };
    conversationState.dbMessages = [
      { content: 'Topic B msg 1', id: 'b1', role: 'user' },
      { content: 'Topic B msg 2', id: 'b2', role: 'assistant' },
    ];

    resolveCancel({ status: 'cancelled', userMessageId: 'm1' });

    await waitFor(() => {
      expect(saveDraft).toHaveBeenCalledWith(
        messageMapKey({ agentId: 'agt-1', threadId: undefined, topicId: null }),
        expect.objectContaining({
          root: expect.objectContaining({
            children: [
              expect.objectContaining({
                children: [expect.objectContaining({ text: 'Topic A prompt', type: 'text' })],
                type: 'paragraph',
              }),
            ],
            type: 'root',
          }),
        }),
      );
      expect(removeTopic).toHaveBeenCalledWith('tpc-1');
      expect(conversationState.editor.setDocument).not.toHaveBeenCalled();
      expect(conversationState.updateInputMessage).not.toHaveBeenCalled();
      expect(conversationState.deleteMessage).not.toHaveBeenCalled();
      expect(toastSuccess).toHaveBeenCalledWith('input.concurrencyLimit.cancelled');
    });
  });

  it('shows cancelTooLate and refreshes when the queued run has already started', async () => {
    seedScheduledTopic({ kind: 'waiting_run_slot', scope: 'personal', userMessageId: 'm1' });
    conversationState.dbMessages = [{ content: 'Already running', id: 'm1', role: 'user' }];
    cancelQueuedRun.mockResolvedValue({ status: 'busy' });

    const refreshTopic = vi.fn().mockResolvedValue(undefined);
    const refreshTopicDetail = vi.fn().mockResolvedValue(undefined);
    useChatStore.setState({ refreshTopic, refreshTopicDetail });

    render(<RunSlotQueueActivity />);
    fireEvent.click(screen.getByRole('button', { name: 'input.concurrencyLimit.cancelQueue' }));

    await waitFor(() => {
      expect(toastInfo).toHaveBeenCalledWith('input.concurrencyLimit.cancelTooLate');
      expect(refreshTopic).toHaveBeenCalled();
      expect(refreshTopicDetail).toHaveBeenCalledWith('tpc-1', true);
      expect(conversationState.deleteMessage).not.toHaveBeenCalled();
    });
  });
});
