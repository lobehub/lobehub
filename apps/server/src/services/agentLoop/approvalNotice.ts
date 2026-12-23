import { notifyLoopApprovals } from '@/business/server/agent-run/notifyLoopApprovals';
import { toolCardId } from '@/database/models/agentTurn/messageLinks';
import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { afterCommit } from './execution';
import type { LockedTurn } from './state';
import { toolIdentity } from './toolCard';

/** Call the user back once the cards can be answered. A visitor decides on the
 * shared page, so the creator of a share is not notified. */
export function announceApprovals(
  { db, row, state }: LockedTurn,
  waiting: { actionId: string; name: string; tool?: ToolDefinition }[],
  created: string[],
) {
  if (!row.topicId || state.agentShare || state.external) return;
  const approvals = waiting
    .map(({ actionId, name, tool }) => ({
      ...toolIdentity(name, tool),
      batchId: toolCardId(actionId),
    }))
    .filter(({ batchId }) => created.includes(batchId));
  if (!approvals.length) return;
  afterCommit(db, async () =>
    afterUnscoped(async () => {
      try {
        await notifyLoopApprovals({
          approvals,
          operationId: row.id,
          userId: row.userId,
          workspaceId: row.workspaceId ?? undefined,
        });
      } catch (error) {
        console.warn('[AgentLoop] Approval notification failed', { error, turnId: row.id });
      }
    }),
  );
}
