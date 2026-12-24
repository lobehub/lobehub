import { type UIChatMessage } from '@lobechat/types';
import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useChatStore } from '@/store/chat';
import { mcpAppContext } from '@/store/mcpApp/context';

import type { ConversationContext } from '../../../../types';
import { createStore } from '../../../index';

// Mock conversation-flow parse so createStore initialization never reaches a real parser.
vi.mock('@lobechat/conversation-flow', () => ({
  parse: (messages: UIChatMessage[]) => {
    const messageMap: Record<string, UIChatMessage> = {};
    for (const msg of messages) messageMap[msg.id] = msg;
    return { flatList: [...messages].sort((a, b) => a.createdAt - b.createdAt), messageMap };
  },
}));

const createTestStore = (context?: Partial<ConversationContext>) =>
  createStore({
    context: {
      agentId: 'agent-1',
      topicId: 'topic-1',
      threadId: null,
      ...context,
    },
  });

describe('sendMessage composer ownership', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the active text draft when dispatching a separate voice message', async () => {
    const store = createTestStore();
    const sendMessage = vi.fn().mockResolvedValue({
      assistantMessageId: 'assistant-1',
      userMessageId: 'user-1',
    });
    vi.spyOn(useChatStore, 'getState').mockReturnValue({ sendMessage } as any);
    store.setState({ inputMessage: 'keep this draft' });

    await act(async () => {
      await store.getState().sendMessage({
        files: [
          {
            audioMetadata: {
              codec: 'opus',
              durationMs: 1200,
              mimeType: 'audio/webm;codecs=opus',
            },
            file: new File(['audio'], 'voice.webm', { type: 'audio/webm;codecs=opus' }),
            id: 'audio-1',
            status: 'success',
          },
        ],
        message: '',
        preserveComposer: true,
      });
    });

    expect(store.getState().inputMessage).toBe('keep this draft');
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ preserveComposer: true }));
  });

  it('uses an explicit migrated context without forwarding the old provider messages', async () => {
    const store = createTestStore({ topicId: null });
    const sendMessage = vi.fn().mockResolvedValue({
      assistantMessageId: 'assistant-1',
      userMessageId: 'user-1',
    });
    vi.spyOn(useChatStore, 'getState').mockReturnValue({ sendMessage } as any);
    store.setState({
      displayMessages: [
        {
          content: 'stale new-topic message',
          createdAt: 1,
          id: 'old-message',
          role: 'user',
          updatedAt: 1,
        },
      ],
    });
    const targetContext = { agentId: 'agent-1', threadId: null, topicId: 'topic-created' };

    await act(async () => {
      await store.getState().sendMessage({
        conversationContext: targetContext,
        files: [],
        message: 'voice follow-up',
        preserveComposer: true,
      });
    });

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ context: targetContext, message: 'voice follow-up' }),
    );
    expect(sendMessage).toHaveBeenCalledWith(
      expect.not.objectContaining({ messages: expect.anything() }),
    );
  });

  it('does not clear or dispatch the draft when cancellation happens inside the before-send hook', async () => {
    const store = createTestStore();
    const sendMessage = vi.fn();
    const controller = new AbortController();
    const abortError = new DOMException('cancelled', 'AbortError');
    let releaseHook!: (allowed: boolean) => void;
    const onBeforeSendMessage = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          releaseHook = resolve;
        }),
    );
    vi.spyOn(useChatStore, 'getState').mockReturnValue({ sendMessage } as any);
    store.setState({
      hooks: { onBeforeSendMessage },
      inputMessage: 'keep this draft',
    });

    const result = store.getState().sendMessage({
      message: 'draft',
      signal: controller.signal,
    });
    controller.abort(abortError);
    releaseHook(true);

    await expect(result).rejects.toBe(abortError);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(store.getState().inputMessage).toBe('keep this draft');
  });

  it('forwards the submission snapshot of a Go topic, ignoring it after a media transaction migrates', async () => {
    const store = createTestStore();
    const send = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(useChatStore, 'getState').mockReturnValue({
      sendMessage: send,
      topicDataMap: {},
      topicDetailMap: { 'topic-a': { id: 'topic-a', metadata: { harness: 'go-v1' } } },
    } as any);
    const original = {
      id: 'original',
      role: 'assistant',
      metadata: { loopHistoryRev: 1 },
    } as UIChatMessage;
    const other = { ...original, id: 'other', metadata: { loopHistoryRev: 2 } };
    const context = { ...store.getState().context, topicId: 'topic-a' };
    const branchAtSend = { context, dbMessages: [original], displayMessages: [original] };
    store.setState({ context, dbMessages: [original, other], displayMessages: [other] });
    await store.getState().sendMessage({ message: 'same', branchAtSend });
    expect(send.mock.calls[0][0]).toMatchObject({
      messages: [original],
      historyAtSend: [original],
    });
    expect(send.mock.calls[0][0]).not.toHaveProperty('branchAtSend');
    await store.getState().sendMessage({
      message: 'migrated',
      conversationContext: { ...context, topicId: 'b' },
      branchAtSend,
    });
    expect(send.mock.calls[1][0]).not.toHaveProperty('messages');
    expect(send.mock.calls[1][0]).not.toHaveProperty('historyAtSend');
  });

  it('sends the messages on screen after the composer checks on the previous engine', async () => {
    const store = createTestStore();
    const send = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(useChatStore, 'getState').mockReturnValue({
      sendMessage: send,
      topicDataMap: {},
      topicDetailMap: { 'topic-1': { id: 'topic-1', metadata: {} } },
    } as any);
    const { context } = store.getState();
    const submitted = { id: 'submitted', role: 'assistant' } as UIChatMessage;
    const latest = { id: 'latest', role: 'assistant' } as UIChatMessage;
    const branchAtSend = { context, dbMessages: [submitted], displayMessages: [submitted] };
    store.setState({ dbMessages: [submitted, latest], displayMessages: [submitted, latest] });

    await store.getState().sendMessage({ branchAtSend, message: 'same' });
    expect(send.mock.calls[0][0].messages).toEqual([submitted, latest]);

    store.setState({ context: { ...context, topicId: 'topic-2' } });
    await store
      .getState()
      .sendMessage({ branchAtSend, conversationContext: context, message: 'switched' });
    expect(send.mock.calls[1][0]).not.toHaveProperty('messages');
  });

  /**
   * @example Send in topic A, switch to topic B while the before-send hook waits.
   */
  it('leaves the composer to the conversation it moved to while the send waited', async () => {
    const store = createTestStore();
    const editor = { setJSONState: vi.fn() };
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    let releaseHook!: () => void;
    const onBeforeSendMessage = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseHook = resolve;
        }),
    );
    vi.spyOn(useChatStore, 'getState').mockReturnValue({ sendMessage } as any);
    const first = {
      id: 'original',
      role: 'assistant',
      metadata: { loopHistoryRev: 2 },
    } as UIChatMessage;
    store.setState({
      editor,
      hooks: { onBeforeSendMessage },
      dbMessages: [first],
      displayMessages: [first],
    } as any);
    const origin = store.getState().context;

    const result = store.getState().sendMessage({
      conversationContext: origin,
      message: 'sent from A',
    });
    store.setState({
      context: { ...origin, topicId: 'topic-2' },
      inputMessage: 'draft of B',
      dbMessages: [],
      displayMessages: [],
    });
    releaseHook();
    await result;

    expect(store.getState().inputMessage).toBe('draft of B');
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        context: origin,
        inputEditor: null,
        messages: [first],
        historyAtSend: [first],
      }),
    );
  });

  it('keeps a composer the send did not clear and does not refill it on refusal', async () => {
    const store = createTestStore();
    const editor = { setJSONState: vi.fn() };
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(useChatStore, 'getState').mockReturnValue({ sendMessage } as any);
    store.setState({ editor, inputMessage: 'newer draft' } as any);

    await store.getState().sendMessage({ composerKept: true, message: 'sent' });

    expect(store.getState().inputMessage).toBe('newer draft');
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ inputEditor: null }));
    expect(sendMessage.mock.calls[0][0]).not.toHaveProperty('composerKept');
  });

  it('still owns the composer of the conversation it was sent from', async () => {
    const store = createTestStore();
    const editor = { setJSONState: vi.fn() };
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(useChatStore, 'getState').mockReturnValue({ sendMessage } as any);
    store.setState({ editor, inputMessage: 'sent' } as any);

    await store.getState().sendMessage({ message: 'sent' });

    expect(store.getState().inputMessage).toBe('');
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ inputEditor: editor }));
  });
});

describe('MCP App context dispatch', () => {
  afterEach(() => vi.restoreAllMocks());
  it('preserves the original request shape when no enabled app context exists', async () => {
    const store = createTestStore();
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(useChatStore, 'getState').mockReturnValue({ sendMessage } as any);
    vi.spyOn(mcpAppContext, 'take').mockReturnValue({ selections: [], restore: vi.fn() });
    await store.getState().sendMessage({ message: 'hello' });
    expect(sendMessage.mock.calls[0][0]).not.toHaveProperty('contextSelections');
    expect(sendMessage.mock.calls[0][0]).not.toHaveProperty('onPreflightFailure');
    expect(sendMessage.mock.calls[0][0]).not.toHaveProperty('onMessageAccepted');
  });
  it('attaches the snapshot and restores it on a failed send', async () => {
    const selection = {
      id: 'view',
      source: 'mcpApp' as const,
      identifier: 'notes',
      content: 'selected',
    };
    const restore = vi.fn();
    const store = createTestStore();
    const sendMessage = vi.fn().mockRejectedValue(new Error('offline'));
    vi.spyOn(useChatStore, 'getState').mockReturnValue({ sendMessage } as any);
    vi.spyOn(mcpAppContext, 'take').mockReturnValue({ selections: [selection], restore });
    await expect(store.getState().sendMessage({ message: 'hello' })).rejects.toThrow('offline');
    expect(sendMessage.mock.calls[0][0].contextSelections).toEqual([selection]);
    expect(restore).toHaveBeenCalledOnce();
  });
  it('keeps the snapshot for the next message when a command stores none', async () => {
    const selection = {
      id: 'view',
      source: 'mcpApp' as const,
      identifier: 'notes',
      content: 'ctx',
    };
    const restore = vi.fn();
    const store = createTestStore();
    // `/compact` compresses history and returns without accepting a message
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(useChatStore, 'getState').mockReturnValue({ sendMessage } as any);
    vi.spyOn(mcpAppContext, 'take').mockReturnValue({ selections: [selection], restore });
    await store.getState().sendMessage({ message: '/compact' });
    expect(restore).toHaveBeenCalledOnce();
  });
  it('spends the snapshot on an accepted message', async () => {
    const selection = {
      id: 'view',
      source: 'mcpApp' as const,
      identifier: 'notes',
      content: 'ctx',
    };
    const restore = vi.fn();
    const onMessageAccepted = vi.fn();
    const store = createTestStore();
    const sendMessage = vi.fn(async (params: { onMessageAccepted?: () => void }) => {
      params.onMessageAccepted?.();
      return undefined;
    });
    vi.spyOn(useChatStore, 'getState').mockReturnValue({ sendMessage } as any);
    vi.spyOn(mcpAppContext, 'take').mockReturnValue({ selections: [selection], restore });
    await store.getState().sendMessage({ message: 'hello', onMessageAccepted });
    expect(restore).not.toHaveBeenCalled();
    expect(onMessageAccepted).toHaveBeenCalledOnce();
  });
});
