import type { ExecAgentResult } from '@lobechat/types';

import { aiAgentService } from '@/services/aiAgent';
import type { ChatStore } from '@/store/chat/store';

export const isQueuedRunSlotResult = (result: ExecAgentResult): boolean =>
  result.success && result.status === 'queued';

export const cancelQueuedRunAfterAbort = (topicId: string | undefined): void => {
  if (!topicId) return;
  void aiAgentService
    .cancelQueuedRun(topicId)
    .catch((err) => console.error('[Gateway] cancelQueuedRun after cancel failed:', err));
};

export const settleQueuedRunSlotResult = async (
  get: () => ChatStore,
  {
    agentShareId,
    parentOperationId,
    topicId,
  }: { agentShareId?: string; parentOperationId?: string; topicId?: string },
): Promise<void> => {
  if (topicId && !agentShareId) {
    await Promise.all([
      get()
        .refreshTopic()
        .catch((err) => console.error('[Gateway] refreshTopic after queued send failed:', err)),
      get()
        .refreshTopicDetail(topicId, true)
        .catch((err) =>
          console.error('[Gateway] refreshTopicDetail after queued send failed:', err),
        ),
    ]);
  }
  if (parentOperationId) get().completeOperation(parentOperationId);
};
