import { heterogeneousAgentService } from '@/services/electron/heterogeneousAgent';
import type { ChatStore } from '@/store/chat/store';

import { unfinishedCallIds } from './cancelledTools';

interface LocalRunCancelOptions {
  /** Main-agent tool calls whose final result already landed; read at the stop. */
  completedCallIds: ReadonlySet<string>;
  mainCallIds: ReadonlySet<string>;
  operationId: string;
  /** The desktop IPC session the run's CLI process belongs to. */
  sessionId: string;
}

/**
 * Stop the CLI process when the run's operation is cancelled, instead of
 * letting it run to completion off-screen. The tool calls the stop cuts off are
 * noted first, so their rows read as interrupted while the process exits.
 */
export const registerLocalRunCancel = (
  get: () => ChatStore,
  { completedCallIds, mainCallIds, operationId, sessionId }: LocalRunCancelOptions,
): void => {
  get().onOperationCancel?.(operationId, async () => {
    get().updateOperationMetadata?.(operationId, {
      cutOffToolCallIds: unfinishedCallIds(mainCallIds, completedCallIds),
    });
    try {
      await heterogeneousAgentService.cancelSession(sessionId);
    } catch (error) {
      // Let the operation layer report an unconfirmed cancellation so a
      // replacement turn cannot start while the native writer may still live.
      console.error('[HeterogeneousAgent] IPC session cancellation failed:', error);
      throw error;
    }
  });
};
