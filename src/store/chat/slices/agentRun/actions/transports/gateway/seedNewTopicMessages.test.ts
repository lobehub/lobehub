import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { seedNewTopicMessages } from './seedNewTopicMessages';

const createMsg = (overrides: Partial<UIChatMessage>): UIChatMessage =>
  ({
    content: 'hi',
    createdAt: 1,
    id: 'msg-1',
    role: 'user',
    updatedAt: 1,
    ...overrides,
  }) as UIChatMessage;

describe('seedNewTopicMessages', () => {
  it('copies optimistic messages into the new topic bucket and remaps client ids', () => {
    const sourceContext = { agentId: 'agent-1', isolatedTopic: true, scope: 'main' as const };
    const resolvedMessageContext = { ...sourceContext, topicId: 'topic-1' };
    const sourceKey = messageMapKey(sourceContext);
    const associateMessageWithOperation = vi.fn();
    const replaceMessages = vi.fn();

    const get = () =>
      ({
        associateMessageWithOperation,
        dbMessagesMap: {
          [sourceKey]: [
            createMsg({ content: 'hi', id: 'tmp-user', role: 'user' }),
            createMsg({
              content: '...',
              id: 'tmp-ast',
              parentId: 'tmp-user',
              role: 'assistant',
            }),
          ],
        },
        replaceMessages,
      }) as any;

    seedNewTopicMessages(get, {
      clientIds: { assistantMessageId: 'tmp-ast', userMessageId: 'tmp-user' },
      parentOperationId: 'op-send-1',
      resolvedMessageContext,
      result: {
        assistantMessageId: 'srv-ast',
        topicId: 'topic-1',
        userMessageId: 'srv-user',
      },
      sourceContext,
    });

    expect(associateMessageWithOperation).toHaveBeenCalledWith('srv-user', 'op-send-1');
    expect(associateMessageWithOperation).toHaveBeenCalledWith('srv-ast', 'op-send-1');
    expect(replaceMessages).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          content: 'hi',
          id: 'srv-user',
          role: 'user',
          topicId: 'topic-1',
        }),
        expect.objectContaining({
          content: '...',
          id: 'srv-ast',
          parentId: 'srv-user',
          role: 'assistant',
          topicId: 'topic-1',
        }),
      ],
      {
        action: 'executeGatewayAgent/seedNewTopicMessages',
        context: resolvedMessageContext,
      },
    );
  });

  it('does nothing when source and target buckets are identical', () => {
    const context = { agentId: 'agent-1', scope: 'main' as const, topicId: 'topic-1' };
    const key = messageMapKey(context);
    const replaceMessages = vi.fn();

    seedNewTopicMessages(
      () =>
        ({
          associateMessageWithOperation: vi.fn(),
          dbMessagesMap: { [key]: [createMsg({ id: 'u1', topicId: 'topic-1' })] },
          replaceMessages,
        }) as any,
      {
        resolvedMessageContext: context,
        result: { topicId: 'topic-1' },
        sourceContext: context,
      },
    );

    expect(replaceMessages).not.toHaveBeenCalled();
  });

  it('does nothing when the target bucket is already populated or source is empty', () => {
    const sourceContext = { agentId: 'agent-1', isolatedTopic: true, scope: 'main' as const };
    const resolvedMessageContext = { ...sourceContext, topicId: 'topic-1' };
    const sourceKey = messageMapKey(sourceContext);
    const targetKey = messageMapKey(resolvedMessageContext);
    const replaceMessages = vi.fn();

    seedNewTopicMessages(
      () =>
        ({
          associateMessageWithOperation: vi.fn(),
          dbMessagesMap: {
            [sourceKey]: [createMsg({ id: 'u1' })],
            [targetKey]: [createMsg({ id: 'existing', topicId: 'topic-1' })],
          },
          replaceMessages,
        }) as any,
      {
        resolvedMessageContext,
        result: { topicId: 'topic-1' },
        sourceContext,
      },
    );

    seedNewTopicMessages(
      () =>
        ({
          associateMessageWithOperation: vi.fn(),
          dbMessagesMap: { [sourceKey]: [] },
          replaceMessages,
        }) as any,
      {
        resolvedMessageContext,
        result: { topicId: 'topic-1' },
        sourceContext,
      },
    );

    expect(replaceMessages).not.toHaveBeenCalled();
  });
});
