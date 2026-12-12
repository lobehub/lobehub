import type { ConversationContext } from '@lobechat/types';

import type { ChatStore } from '@/store/chat/store';

import { releaseClientTopicRun } from '../../../lifecycle/releaseClientTopicRun';

/**
 * Hands a client run's topic back when the run throws before `completeRun`.
 * Armed once the run persists `running` on its topic, disarmed (`release`
 * cleared) when `completeRun` or a park takes over the topic's status.
 */
export interface ClientTopicClaim {
  release?: () => Promise<void>;
}

/**
 * Arm `claim` for a run that just wrote `running` on its topic. The release
 * ends what the throw left behind: a local op still marked running would keep
 * this tab's spinner (and the newer-run guard) alive with nothing behind it,
 * so it fails the op, unless a Stop already cancelled it, then gives the
 * topic back.
 */
export const armClientTopicClaim = (
  claim: ClientTopicClaim,
  get: () => ChatStore,
  { context, operationId }: { context: ConversationContext; operationId: string },
) => {
  claim.release = async () => {
    const operation = get().operations[operationId];
    if (operation?.status === 'running') {
      get().failOperation(operationId, {
        message: 'Agent runtime execution failed',
        type: 'runtime_error',
      });
    }
    await releaseClientTopicRun(get, {
      context,
      disposition: operation?.status === 'cancelled' ? 'cancelled' : 'failed',
      operationId,
    });
  };
};
