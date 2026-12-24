import { Code, ConnectError } from '@connectrpc/connect';
import { eq } from 'drizzle-orm';

import { type AgentOperationItem, agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { TurnScope } from '@/server/modules/AgentLoop/proto/input_pb';

import { sha256 } from './seal';

/** A turn Go runs. Its conversation may be gone by the time it ends. */
export type HostOperation = AgentOperationItem;

export const endedStatuses = ['abandoned', 'done', 'error', 'interrupted'] as const;

export const isEnded = ({ status }: Pick<HostOperation, 'status'>) =>
  (endedStatuses as readonly string[]).includes(status);

/**
 * Ownership always comes from the operation row. The scope in a request only
 * has to agree with it, so a mixed up turn stops here.
 */
export async function loadOperation(
  db: LobeChatDatabase,
  turnId: string,
  scope: TurnScope | undefined,
): Promise<HostOperation> {
  const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
  if (!row) throw new ConnectError('Turn not found', Code.NotFound);

  // Deleting the conversation clears its columns, which is not a mismatch.
  const differs = (stored: string | null, sent: string | undefined) =>
    stored !== null && stored !== (sent || null);
  if (
    !scope ||
    row.userId !== scope.userId ||
    (row.workspaceId ?? '') !== (scope.workspaceId ?? '') ||
    differs(row.agentId, scope.agentId) ||
    differs(row.topicId, scope.topicId) ||
    differs(row.threadId, scope.threadId)
  )
    throw new ConnectError('Turn belongs to another conversation', Code.PermissionDenied);
  return row;
}

/** The same call always starts the same child, however often it is sent. */
export const childTurnId = (dispatchId: string, index = 0) =>
  `op_go_${sha256(JSON.stringify(['child', dispatchId, index])).slice(0, 32)}`;

export const childAnchorId = (dispatchId: string, toolCallId: string) =>
  `msg_${sha256(JSON.stringify(['anchor', dispatchId, toolCallId])).slice(0, 32)}`;
