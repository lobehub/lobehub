import type { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { instantiateVerifyPlanOnStart } from '../verify';

/** A task's acceptance policy becomes the plan its delivery is judged against. */
export async function planVerification(
  db: LobeChatDatabase,
  operation: Pick<
    typeof agentOperations.$inferSelect,
    'id' | 'parentOperationId' | 'userId' | 'workspaceId'
  > & { taskId?: string | null },
) {
  if (!operation.taskId || operation.parentOperationId) return;
  await instantiateVerifyPlanOnStart(
    db,
    operation.userId,
    { operationId: operation.id, taskId: operation.taskId },
    operation.workspaceId ?? undefined,
  );
}
