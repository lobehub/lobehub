import type { LoopManualCompaction } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { t } from 'i18next';

import { getActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { getEffectiveConversationModelConfig } from '@/features/Conversation/store/utils/effectiveModel';
import { createLoopClient, LoopRequestError } from '@/services/agentLoop';
import { scheduleQueuedFollowUp } from '@/store/chat/slices/agentRun/actions/lifecycle/queuedFollowUp';
import { operationSelectors } from '@/store/chat/slices/operation/selectors';
import type { ChatStore } from '@/store/chat/store';
import { visibleLoopBranch } from '@/store/chat/utils/loopBranch';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import type { ContextCompressionParams } from './compression';

const failure = (error: unknown) => {
  if (error instanceof LoopRequestError) {
    if (error.status === 401 || error.status === 403)
      return t('loop.compact.denied', { ns: 'chat' });
    if (error.status === 409 || error.status === 412)
      return t('loop.compact.refresh', { ns: 'chat' });
  }
  return t('loop.compact.unavailable', { ns: 'chat' });
};

const compacted = (range?: LoopManualCompaction) => {
  toast.success({
    description: range
      ? t('loop.compact.range', {
          after: range.afterTokens.toLocaleString(),
          before: range.beforeTokens.toLocaleString(),
          count: range.messageCount,
          ns: 'chat',
        })
      : undefined,
    title: t('loop.compact.applied', { ns: 'chat' }),
  });
};

/** The server records a boundary on this branch. Never stage a summary row,
 * send message text, or retry a write whose result may have been lost. */
export const compactLoopContext = async (
  { context, parentOperationId, beforeMessageId }: ContextCompressionParams,
  get: () => ChatStore,
  workspaceId: string | null,
): Promise<boolean> => {
  const { agentId, topicId, threadId } = context;
  if (!topicId || (context.scope === 'thread' && (context.isNew || !threadId))) {
    toast.info(t('loop.compact.empty', { ns: 'chat' }));
    return false;
  }

  const { model, provider } = getEffectiveConversationModelConfig(context);
  if (!model || !provider || workspaceId !== getActiveWorkspaceId()) {
    toast.error(t('loop.compact.refresh', { ns: 'chat' }));
    return false;
  }
  const state = get();
  const key = messageMapKey(context);
  const { parentMessageId } = visibleLoopBranch(
    state.dbMessagesMap[key] ?? [],
    state.messagesMap[key] ?? [],
    context,
    (id) => operationSelectors.isMessageCreating(id)(state),
  );
  const { operationId, abortController } = state.startOperation({
    context,
    parentOperationId,
    type: 'contextCompression',
  });
  const { signal } = abortController;
  try {
    const result = await createLoopClient(workspaceId).compact(
      {
        agentId,
        topicId,
        threadId: threadId ?? undefined,
        model,
        provider,
        beforeMessageId,
        parentMessageId,
      },
      signal,
    );
    if (signal.aborted) return false;
    get().completeOperation(operationId);
    if (workspaceId !== getActiveWorkspaceId()) return false;
    if (!parentOperationId) scheduleQueuedFollowUp(get, context, operationId);
    if (!result.applied) {
      toast.info(t('loop.compact.empty', { ns: 'chat' }));
      return false;
    }

    compacted(result.manualCompaction);
    return true;
  } catch (error) {
    if (!signal.aborted) {
      const message = failure(error);
      get().failOperation(operationId, { message, type: 'compression_failed' });
      if (workspaceId === getActiveWorkspaceId()) toast.error(message);
    }
    return false;
  }
};
