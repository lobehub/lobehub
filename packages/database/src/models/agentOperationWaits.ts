import type { AgentOperationStatus } from '@lobechat/types';
import { and, desc, eq, inArray, type SQL } from 'drizzle-orm';

import { agentOperations } from '../schemas/agentOperations';
import type { LobeChatDatabase } from '../type';

/**
 * Atomically move one operation from `from` to `to`. True only for the caller
 * that moved it, so of several racing callers exactly one acts on the move.
 */
export const moveOperationStatus = async (
  db: LobeChatDatabase,
  ownership: SQL | undefined,
  operationId: string,
  from: AgentOperationStatus,
  to: AgentOperationStatus,
): Promise<boolean> => {
  const rows = await db
    .update(agentOperations)
    .set({ status: to })
    .where(and(eq(agentOperations.id, operationId), ownership, eq(agentOperations.status, from)))
    .returning({ id: agentOperations.id });
  return rows.length === 1;
};

export const listClientWaits = (
  db: LobeChatDatabase,
  ownership: SQL | undefined,
  { limit = 20, providers }: { limit?: number; providers?: string[] },
) =>
  db
    .select({
      id: agentOperations.id,
      provider: agentOperations.provider,
      topicId: agentOperations.topicId,
    })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.status, 'waiting_for_client'),
        ownership,
        providers ? inArray(agentOperations.provider, providers) : undefined,
      ),
    )
    .orderBy(desc(agentOperations.createdAt))
    .limit(limit);
