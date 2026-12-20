import { and, eq, inArray, type SQL } from 'drizzle-orm';

import { agentOperations } from '../schemas/agentOperations';
import type { LobeChatDatabase } from '../type';
import { readableOperationSource } from '../utils/operationSource';

export const findScopedOperation = async (
  db: LobeChatDatabase,
  ownership: SQL | undefined,
  operationId: string,
) => {
  const [row] = await db
    .select()
    .from(agentOperations)
    .where(and(eq(agentOperations.id, operationId), ownership))
    .limit(1);
  return row ?? null;
};

export const findLiveTopicOperations = (
  db: LobeChatDatabase,
  ownership: SQL | undefined,
  topicId: string,
) =>
  db
    .select()
    .from(agentOperations)
    .where(
      and(
        ownership,
        eq(agentOperations.topicId, topicId),
        inArray(agentOperations.status, [
          'running',
          'waiting_for_human',
          'waiting_for_async_tool',
          'waiting_for_client',
        ]),
      ),
    );

export type OperationSource = {
  id: string;
  agentId: string | null;
  topicId: string | null;
  threadId?: string | null;
};

export async function stillReadable(
  db: LobeChatDatabase,
  ownership: SQL | undefined,
  sources: OperationSource[],
) {
  if (!sources.length) return true;
  const current = await db
    .select({
      id: agentOperations.id,
      agentId: agentOperations.agentId,
      topicId: agentOperations.topicId,
      threadId: agentOperations.threadId,
    })
    .from(agentOperations)
    .where(
      and(
        inArray(
          agentOperations.id,
          sources.map((source) => source.id),
        ),
        ownership,
        readableOperationSource(),
      ),
    );
  const byId = new Map(current.map((row) => [row.id, row]));
  return sources.every((source) => {
    const row = byId.get(source.id);
    return (
      row &&
      row.agentId === source.agentId &&
      row.topicId === source.topicId &&
      (source.threadId === undefined || row.threadId === source.threadId)
    );
  });
}
