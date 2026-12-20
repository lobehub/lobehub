import type { ChatContextContent, ConversationContext } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { checkProjectExecution } from '@/features/Projects/WorkingDirectories/checkExecution';
import { useChatStore } from '@/store/chat';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { fileChatSelectors, useFileStore } from '@/store/file';
import type { UploadFileItem } from '@/types/files/upload';

import { sendComposerDraft } from './sendComposerDraft';
import { createSendPreflightGate } from './utils';

vi.mock('@/features/Projects/WorkingDirectories/checkExecution', () => ({
  checkProjectExecution: vi.fn(),
}));

vi.mock('@/features/ChatInput/ControlBar/DraftGit', () => ({
  needsSendTimeGit: () => false,
  prepareComposerGitSend: vi.fn(async () => ({ ok: true })),
  snapshotDraftGit: () => undefined,
}));

const topicA = { agentId: 'agent-1', topicId: 'topic-a' } as ConversationContext;
const topicB = { agentId: 'agent-1', topicId: 'topic-b' } as ConversationContext;
const keyA = messageMapKey(topicA);
const keyB = messageMapKey(topicB);

const upload = (id: string) =>
  ({ file: new File([], `${id}.txt`), id, status: 'success' }) as UploadFileItem;
const selection = (id: string) => ({ content: id, id, type: 'text' }) as ChatContextContent;

/** A project-directory preflight that resolves only when the test says so. */
const holdPreflight = () => {
  let release!: () => void;
  vi.mocked(checkProjectExecution).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  return () => release();
};

/** The composer's editor: one instance, whose content follows the open conversation. */
const createEditor = (markdown: string, json: Record<string, unknown>) => {
  const live = { json: json as Record<string, unknown> | undefined, markdown };
  const clearContent = vi.fn(() => {
    live.json = undefined;
    live.markdown = '';
  });
  return {
    clearContent,
    handlers: {
      clearContent,
      getEditorData: () => live.json,
      getMarkdownContent: () => live.markdown,
    },
    live,
  };
};

const createComposer = (context: ConversationContext) => {
  const state = {
    commitScheduledSend: vi.fn(async () => true),
    context,
    scheduledSendAt: undefined as string | undefined,
  };
  const sendMessage = vi.fn(async (_params: Record<string, unknown>) => {});
  const deps = {
    contextKey: messageMapKey(context),
    gate: createSendPreflightGate(),
    sendMessage,
    storeApi: { getState: () => state },
  };
  return { deps, sendMessage, state };
};

beforeEach(() => {
  vi.mocked(checkProjectExecution).mockReset();
  vi.mocked(checkProjectExecution).mockResolvedValue(undefined);
  localStorage.clear();
  useFileStore.setState({ chatContextSelectionsByContext: {}, chatUploadFileListByContext: {} });
});

describe('bound Go compact commands', () => {
  it.each(['tag', 'plain text'])(
    'intercepts %s before scheduling or preparing files',
    async (type) => {
      const { deps, sendMessage, state } = createComposer(topicA);
      const before = useChatStore.getState();
      const executeCompression = vi.fn().mockResolvedValue(true);
      useChatStore.setState({
        executeCompression,
        topicDetailMap: {
          'topic-a': { id: 'topic-a', metadata: { harness: 'go-v1' } } as NonNullable<
            typeof before.topicDetailMap
          >[string],
        },
      });
      state.scheduledSendAt = 'scheduled';
      const editor =
        type === 'tag'
          ? createEditor('Compact context', {
              root: {
                children: [
                  { type: 'action-tag', actionCategory: 'command', actionType: 'compact' },
                ],
              },
            })
          : createEditor('  /compact\n', {});
      try {
        await sendComposerDraft(editor.handlers, deps as any);
        expect(checkProjectExecution).not.toHaveBeenCalled();
        expect(state.commitScheduledSend).not.toHaveBeenCalled();
        expect(executeCompression).toHaveBeenCalledWith(topicA, '');
        expect(sendMessage).not.toHaveBeenCalled();
        expect(editor.clearContent).toHaveBeenCalledOnce();
      } finally {
        useChatStore.setState(before);
      }
    },
  );

  it('keeps literal compact text as a prompt on a legacy topic', async () => {
    const { deps, sendMessage } = createComposer(topicA);
    await sendComposerDraft(createEditor('/compact', {}).handlers, deps as any);
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ message: '/compact' }));
  });
});

describe('sendComposerDraft while project preflight is pending (#20824)', () => {
  it('captures the selected branch before an async directory check', async () => {
    const release = holdPreflight();
    const { deps, sendMessage, state } = createComposer(topicA);
    const original = {
      id: 'original',
      role: 'assistant',
      topicId: topicA.topicId,
      metadata: { loopHistoryRev: 1 },
    };
    const other = { ...original, id: 'other', metadata: { loopHistoryRev: 2 } };
    Object.assign(state, { dbMessages: [original], displayMessages: [original] });
    const sending = sendComposerDraft(createEditor('reply', {}).handlers, deps as any);
    Object.assign(state, { dbMessages: [original, other], displayMessages: [other] });
    release();
    await sending;
    expect(sendMessage.mock.calls[0][0]).toMatchObject({
      branchAtSend: { context: topicA, dbMessages: [original], displayMessages: [original] },
    });
  });

  /**
   * @example Send "Original message", then keep typing before the directory check returns.
   */
  it('sends the draft as it was at Send and keeps the one edited meanwhile', async () => {
    const release = holdPreflight();
    const editor = createEditor('Original message', { doc: 'original' });
    const { deps, sendMessage } = createComposer(topicA);

    const sending = sendComposerDraft(editor.handlers, deps as any);
    editor.live.markdown = 'Original message plus another sentence';
    editor.live.json = { doc: 'newer' };
    release();
    await sending;

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][0]).toMatchObject({
      composerKept: true,
      editorData: { doc: 'original' },
      message: 'Original message',
    });
    expect(editor.clearContent).not.toHaveBeenCalled();
    expect(editor.live).toEqual({
      json: { doc: 'newer' },
      markdown: 'Original message plus another sentence',
    });
  });

  /**
   * @example Send with A.txt and one quote; attach B.txt and quote again before the check returns.
   */
  it('takes only what was attached or selected at Send out of the composer', async () => {
    useFileStore.setState({
      chatContextSelectionsByContext: { [keyA]: [selection('quote-sent')] },
      chatUploadFileListByContext: { [keyA]: [upload('a')] },
    });
    const release = holdPreflight();
    const editor = createEditor('Original message', { doc: 'original' });
    const { deps, sendMessage } = createComposer(topicA);

    const sending = sendComposerDraft(editor.handlers, deps as any);
    useFileStore.setState({
      chatContextSelectionsByContext: { [keyA]: [selection('quote-sent'), selection('quote-new')] },
      chatUploadFileListByContext: { [keyA]: [upload('a'), upload('b')] },
    });
    release();
    await sending;

    const sent = sendMessage.mock.calls[0][0] as any;
    expect(sent.files.map((file: UploadFileItem) => file.id)).toEqual(['a']);
    expect(sent.contextSelections.map((item: { id: string }) => item.id)).toEqual(['quote-sent']);

    const fileState = useFileStore.getState();
    expect(
      fileChatSelectors
        .chatUploadFileList(keyA)(fileState)
        .map((f) => f.id),
    ).toEqual(['b']);
    expect(
      fileChatSelectors
        .chatContextSelections(keyA)(fileState)
        .map((item) => item.id),
    ).toEqual(['quote-new']);
  });

  /**
   * @example Send in topic A, open topic B (which has its own draft) before the check returns.
   */
  it('sends to the conversation it was written in and leaves the one opened meanwhile alone', async () => {
    useFileStore.setState({ chatUploadFileListByContext: { [keyB]: [upload('b-draft-file')] } });
    const release = holdPreflight();
    const editor = createEditor('Original message', { doc: 'original' });
    const { deps, sendMessage, state } = createComposer(topicA);

    const sending = sendComposerDraft(editor.handlers, deps as any);
    state.context = topicB;
    editor.live.markdown = 'Draft of B';
    editor.live.json = { doc: 'b' };
    release();
    await sending;

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][0]).toMatchObject({
      composerKept: true,
      conversationContext: topicA,
      message: 'Original message',
    });
    expect(editor.clearContent).not.toHaveBeenCalled();
    expect(editor.live.markdown).toBe('Draft of B');
    expect(
      fileChatSelectors
        .chatUploadFileList(keyB)(useFileStore.getState())
        .map((f) => f.id),
    ).toEqual(['b-draft-file']);
  });

  /**
   * @example Press Send twice before the directory check returns.
   */
  it('submits once when Send is pressed again while the preflight is pending', async () => {
    const release = holdPreflight();
    const editor = createEditor('Original message', { doc: 'original' });
    const { deps, sendMessage } = createComposer(topicA);

    const first = sendComposerDraft(editor.handlers, deps as any);
    const second = sendComposerDraft(editor.handlers, deps as any);
    release();
    await Promise.all([first, second]);

    expect(checkProjectExecution).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // Dispatched: a follow-up typed during generation still sends.
    editor.live.markdown = 'Follow-up';
    await sendComposerDraft(editor.handlers, deps as any);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1][0]).toMatchObject({ message: 'Follow-up' });
  });

  it('keeps the composer and lets Send retry when the preflight rejects', async () => {
    vi.mocked(checkProjectExecution).mockRejectedValueOnce(new Error('directory unlinked'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useFileStore.setState({ chatUploadFileListByContext: { [keyA]: [upload('a')] } });
    const editor = createEditor('Original message', { doc: 'original' });
    const { deps, sendMessage } = createComposer(topicA);

    await sendComposerDraft(editor.handlers, deps as any);

    expect(sendMessage).not.toHaveBeenCalled();
    expect(editor.clearContent).not.toHaveBeenCalled();
    expect(
      fileChatSelectors
        .chatUploadFileList(keyA)(useFileStore.getState())
        .map((f) => f.id),
    ).toEqual(['a']);

    await sendComposerDraft(editor.handlers, deps as any);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(editor.clearContent).toHaveBeenCalledTimes(1);
  });

  it('schedules for the agent and time captured at Send', async () => {
    const release = holdPreflight();
    const editor = createEditor('Later', { doc: 'later' });
    const { deps, state } = createComposer(topicA);
    state.scheduledSendAt = '2026-12-13T09:00:00.000Z';

    const sending = sendComposerDraft(editor.handlers, deps as any);
    state.context = { agentId: 'agent-2', topicId: 'topic-c' } as ConversationContext;
    state.scheduledSendAt = '2026-12-14T09:00:00.000Z';
    release();
    await sending;

    expect(state.commitScheduledSend).toHaveBeenCalledWith('Later', [], {
      agentId: 'agent-1',
      runAt: '2026-12-13T09:00:00.000Z',
    });
    expect(editor.clearContent).not.toHaveBeenCalled();
  });
});
