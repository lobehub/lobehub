import type { ConversationContext } from '@lobechat/types';

import { topicService } from '@/services/topic';
import type { ChatStore } from '@/store/chat/store';

export type LiveTopicStatus = 'running' | 'waitingForHuman';

interface OperationTopicStatusWriterParams {
  context: ConversationContext;
  get: () => ChatStore;
  /** True once this handler has seen the run's terminal event. */
  isTerminal: () => boolean;
  /** Server operation id the topic's settle is keyed on. */
  operationId: string;
}

/**
 * Persist a live run's topic status, then mirror it locally.
 *
 * The server owns the fence: `updateOperationTopicStatus` drops the write once
 * it has settled `operationId`, because the run can end between the handler's
 * "not terminal yet" check and the write landing (T-15108: a rejected Claude
 * Code approval left the topic spinning). The local pin waits for that answer
 * so a rejected write never pins `running` over the next topic refetch.
 */
export const createOperationTopicStatusWriter = ({
  context,
  get,
  isTerminal,
  operationId,
}: OperationTopicStatusWriterParams) => {
  // Writes go out one at a time: concurrent requests can land out of order and
  // leave an older `waitingForHuman` over the `running` that replaced it.
  let previousWrite: Promise<void> = Promise.resolve();

  return (status: LiveTopicStatus) => {
    const topicId = context.topicId;
    if (!topicId) return;

    previousWrite = previousWrite
      .then(() => topicService.updateOperationTopicStatus(topicId, operationId, status))
      .then((result) => {
        // The terminal event may arrive while the write is in flight; its own
        // local mirror is newer than this status.
        if (result.status !== 'updated' || isTerminal()) return;
        get().internal_pinTopicStatus?.({
          agentId: context.agentId,
          groupId: context.groupId,
          ...(context.scope === 'group' || context.scope === 'group_agent'
            ? { scope: context.scope }
            : {}),
          status,
          topicId,
        });
      })
      .catch((error) => {
        console.error('[gatewayEventHandler] updateOperationTopicStatus failed:', error);
      });
  };
};
