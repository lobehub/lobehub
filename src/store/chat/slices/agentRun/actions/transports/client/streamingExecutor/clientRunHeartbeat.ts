import { topicService } from '@/services/topic';
import { type ChatStore } from '@/store/chat/store';

// Keep the lease through background tabs and async tools. An approval or a
// terminal transition ends the local operation, so no sidebar needs to be open.
export const startClientRunHeartbeat = (get: () => ChatStore, topicId: string, runId: string) => {
  const tick = async () => {
    const op = get().operations[runId];
    if (
      op?.status !== 'running' ||
      op.context.topicId !== topicId ||
      op.metadata.isAborting ||
      op.abortController.signal.aborted
    )
      return;
    try {
      if (!(await topicService.heartbeatClientRun(topicId, runId))) return;
    } catch (error) {
      console.error('[clientRunHeartbeat] renewal failed:', error);
    }
    setTimeout(tick, 60_000);
  };
  setTimeout(tick, 60_000);
};
