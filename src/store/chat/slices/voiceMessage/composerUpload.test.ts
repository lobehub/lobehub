import type { UploadFileItem } from '@lobechat/types';
import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fileService } from '@/services/file';
import { useChatStore } from '@/store/chat/store';
import { LOCAL_MESSAGE_SCOPE } from '@/store/chat/utils/localMessages';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { useFileStore } from '@/store/file/store';

import type { SendComposerUploadMessageParams } from './action';
import { getChipUploadPercent, getPendingUploadProgress, pendingMessageUploadKey } from './sources';

const context = { agentId: 'agent-image', topicId: 'topic-image' };
const messagesKey = messageMapKey(context);
const composerKey = 'composer-key';

const imageChip = (id: string, value: Partial<UploadFileItem> = {}): UploadFileItem => ({
  agentId: context.agentId,
  base64Url: `data:image/png;base64,${id}`,
  file: new File(['png'], `${id}.png`, { type: 'image/png' }),
  id,
  previewUrl: `blob:${id}`,
  status: 'uploading',
  uploadState: { progress: 0, restTime: 1, speed: 1 },
  ...value,
});

const getMessage = (messageId: string) =>
  useChatStore.getState().dbMessagesMap[messagesKey]?.find((message) => message.id === messageId);

const updateChip = (messageId: string, id: string, value: Partial<UploadFileItem>) =>
  act(() => {
    useFileStore.getState().dispatchChatUploadFileList(pendingMessageUploadKey(messageId), {
      id,
      type: 'updateFile',
      value,
    });
  });

let createdMessageIds: string[] = [];

const startMessage = (send: SendComposerUploadMessageParams['send']) => {
  let messageId: string | undefined;
  act(() => {
    messageId = useChatStore.getState().sendComposerUploadMessage({
      content: 'two pictures [Image #1] [Image #2]',
      context,
      fileIds: ['chip-1', 'chip-2'],
      send,
      uploadContextKey: composerKey,
    });
  });
  if (!messageId) throw new Error('Expected the message to start');
  createdMessageIds.push(messageId);
  return messageId;
};

beforeEach(() => {
  vi.clearAllMocks();
  useChatStore.getState().reset();
  useFileStore.getState().reset();
  useChatStore.setState({
    activeAgentId: context.agentId,
    activeTopicId: context.topicId,
    dbMessagesMap: {},
    messagesMap: {},
    voiceMessageUploadMap: {},
  });
  useFileStore.setState({
    chatUploadFileListByContext: {
      [composerKey]: [
        imageChip('chip-1'),
        imageChip('chip-2', { status: 'success', fileUrl: 'https://f/2.png', id: 'chip-2' }),
        imageChip('chip-failed', { status: 'error' }),
      ],
    },
  });
  createdMessageIds = [];
  vi.spyOn(fileService, 'removeUnreferencedFile').mockResolvedValue(undefined);
  vi.spyOn(fileService, 'removeFile').mockResolvedValue(undefined);
});

afterEach(async () => {
  for (const messageId of createdMessageIds) {
    await useChatStore.getState().cancelVoiceMessage(messageId);
  }
  vi.restoreAllMocks();
});

describe('sendComposerUploadMessage', () => {
  it('shows the message with local previews at once and sends only after the uploads finish', async () => {
    const send = vi.fn<SendComposerUploadMessageParams['send']>().mockResolvedValue(undefined);

    const messageId = startMessage(send);

    // The composer no longer holds the sent chips; the failed one stays to retry or remove.
    expect(
      useFileStore.getState().chatUploadFileListByContext[composerKey]?.map((file) => file.id),
    ).toEqual(['chip-failed']);
    expect(getMessage(messageId)).toMatchObject({
      content: 'two pictures [Image #1] [Image #2]',
      imageList: [
        { id: 'chip-1', url: 'data:image/png;base64,chip-1' },
        { id: 'chip-2', url: 'https://f/2.png' },
      ],
      metadata: { scope: LOCAL_MESSAGE_SCOPE },
      role: 'user',
    });

    updateChip(messageId, 'chip-1', { uploadState: { progress: 50, restTime: 1, speed: 1 } });
    await waitFor(() =>
      expect(useChatStore.getState().voiceMessageUploadMap[messageId]).toMatchObject({
        items: {
          'chip-1': { progress: 53, status: 'uploading' },
          'chip-2': { progress: 100, status: 'done' },
        },
        status: 'uploading',
      }),
    );
    expect(send).not.toHaveBeenCalled();

    updateChip(messageId, 'chip-1', {
      fileUrl: 'https://f/1.png',
      id: 'file-1',
      status: 'success',
    });

    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0][0].map((file) => file.id)).toEqual(['file-1', 'chip-2']);
    expect(send.mock.calls[0][1]).toMatchObject({ context, messageId });
  });

  it('marks the message failed when an upload fails, and retries only the failed image in place', async () => {
    const send = vi.fn<SendComposerUploadMessageParams['send']>().mockResolvedValue(undefined);
    const retry = vi
      .spyOn(useFileStore.getState(), 'retryChatUploadFile')
      .mockImplementation(async (key, id) => {
        const list = useFileStore.getState().chatUploadFileListByContext[key]!;
        useFileStore.setState({
          chatUploadFileListByContext: {
            ...useFileStore.getState().chatUploadFileListByContext,
            [key]: list.map((file) => (file.id === id ? imageChip('chip-1-retry') : file)),
          },
        });
      });

    const messageId = startMessage(send);
    updateChip(messageId, 'chip-1', { error: 'Network error', status: 'error' });

    await waitFor(() =>
      expect(useChatStore.getState().voiceMessageUploadMap[messageId]).toMatchObject({
        error: 'upload',
        items: { 'chip-1': { status: 'failed' } },
        status: 'failed',
      }),
    );
    expect(getMessage(messageId)).toMatchObject({ id: messageId });
    expect(send).not.toHaveBeenCalled();

    act(() => useChatStore.getState().retryVoiceMessage(messageId));

    await waitFor(() =>
      expect(retry).toHaveBeenCalledWith(pendingMessageUploadKey(messageId), 'chip-1'),
    );
    // The retried chip reports against the first image of the row, which keeps its id.
    await waitFor(() =>
      expect(useChatStore.getState().voiceMessageUploadMap[messageId]).toMatchObject({
        items: { 'chip-1': { status: 'uploading' } },
        status: 'uploading',
      }),
    );

    updateChip(messageId, 'chip-1-retry', {
      fileUrl: 'https://f/1.png',
      id: 'file-1',
      status: 'success',
    });

    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0][0].map((file) => file.id)).toEqual(['file-1', 'chip-2']);
  });

  it('discards the message and its uploads when cancelled while uploading', async () => {
    const send = vi.fn<SendComposerUploadMessageParams['send']>();

    const messageId = startMessage(send);
    await act(async () => {
      await useChatStore.getState().cancelVoiceMessage(messageId);
    });

    expect(getMessage(messageId)).toBeUndefined();
    expect(useChatStore.getState().voiceMessageUploadMap[messageId]).toBeUndefined();
    expect(
      useFileStore.getState().chatUploadFileListByContext[pendingMessageUploadKey(messageId)],
    ).toBeUndefined();
    // The settled upload had a server row, which goes with the message unless still referenced.
    expect(fileService.removeUnreferencedFile).toHaveBeenCalledWith('chip-2');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('pending upload progress', () => {
  it('runs one percentage across hashing, transfer and processing', () => {
    const at = (status: UploadFileItem['status'], progress: number) =>
      getChipUploadPercent({ status, uploadState: { progress, restTime: 0, speed: 0 } });

    expect(at('pending', 100)).toBe(10);
    expect(at('uploading', 0)).toBe(10);
    expect(at('uploading', 100)).toBe(95);
    expect(at('processing', 0)).toBe(95);
    expect(at('success', 0)).toBe(100);
    expect(at('error', 80)).toBe(0);
  });

  it('matches chips to the row by position', () => {
    expect(
      getPendingUploadProgress(
        [
          { status: 'success', uploadState: undefined },
          { status: 'error', uploadState: undefined },
        ],
        ['image-a', 'image-b'],
      ),
    ).toEqual({
      items: {
        'image-a': { progress: 100, status: 'done' },
        'image-b': { progress: 0, status: 'failed' },
      },
      progress: 50,
    });
  });
});
