import type { ConversationContext } from '@lobechat/types';

import type { ChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import type { ExecuteGatewayAgentParams } from './executeGatewayAgentParams';

interface SeedNewTopicMessagesParams {
  clientIds?: ExecuteGatewayAgentParams['clientIds'];
  parentOperationId?: string;
  resolvedMessageContext: ConversationContext;
  result: {
    assistantMessageId?: string;
    topicId: string;
    userMessageId?: string;
  };
  sourceContext: ConversationContext;
}

/**
 * Carry optimistic messages from the source bucket (e.g. `main_<agent>_new` for
 * an isolated Home send) into the newly created topic bucket before
 * `onTopicCreated` switches the route/context to `result.topicId`.
 *
 * Without this, the destination ChatList mounts against an uninitialized bucket
 * (`messagesInit === false`) and flashes `SkeletonList` until the post-create
 * `getMessages` round-trip returns.
 */
export const seedNewTopicMessages = (
  get: () => ChatStore,
  {
    clientIds,
    parentOperationId,
    resolvedMessageContext,
    result,
    sourceContext,
  }: SeedNewTopicMessagesParams,
): void => {
  const sourceKey = messageMapKey(sourceContext);
  const targetKey = messageMapKey(resolvedMessageContext);
  if (sourceKey === targetKey) return;

  const state = get();
  if (state.dbMessagesMap?.[targetKey]) return;

  const sourceMessages = state.dbMessagesMap?.[sourceKey];
  if (!sourceMessages?.length) return;

  const remapId = (id: string) => {
    if (result.userMessageId && clientIds?.userMessageId && id === clientIds.userMessageId) {
      return result.userMessageId;
    }
    if (
      result.assistantMessageId &&
      clientIds?.assistantMessageId &&
      id === clientIds.assistantMessageId
    ) {
      return result.assistantMessageId;
    }
    return id;
  };

  const seededMessages = sourceMessages.map((msg) => ({
    ...msg,
    id: remapId(msg.id),
    ...(msg.parentId ? { parentId: remapId(msg.parentId) } : {}),
    topicId: result.topicId,
  }));

  if (parentOperationId) {
    if (result.userMessageId && result.userMessageId !== clientIds?.userMessageId) {
      state.associateMessageWithOperation(result.userMessageId, parentOperationId);
    }
    if (result.assistantMessageId && result.assistantMessageId !== clientIds?.assistantMessageId) {
      state.associateMessageWithOperation(result.assistantMessageId, parentOperationId);
    }
  }

  state.replaceMessages(seededMessages, {
    action: 'executeGatewayAgent/seedNewTopicMessages',
    context: resolvedMessageContext,
  });
};

export const handoffCreatedTopic = async (
  get: () => ChatStore,
  params: SeedNewTopicMessagesParams & {
    onTopicCreated?: (topicId: string) => void | Promise<void>;
  },
): Promise<void> => {
  seedNewTopicMessages(get, params);
  try {
    await params.onTopicCreated?.(params.result.topicId);
  } catch (error) {
    console.error('[Gateway] onTopicCreated callback failed:', error);
  }
};
