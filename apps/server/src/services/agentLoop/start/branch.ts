import { TRPCError } from '@trpc/server';
import { and, eq, notInArray } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  type BranchHead,
  branchHead,
  type BranchOwner,
  initialBranch,
  writeBranch,
} from '@/database/utils/loopBranch';
import { conversationBusy } from '@/server/services/aiAgent/topicStartReservation';

import { endedStatuses } from '../host/operation';

/**
 * A turn gives its conversation back when it ends. One that ended in another
 * way, or was deleted, must not keep it.
 */
const isGoing = async (db: LobeChatDatabase, turnId: string) => {
  const [turn] = await db
    .select({ id: agentOperations.id })
    .from(agentOperations)
    .where(
      and(eq(agentOperations.id, turnId), notInArray(agentOperations.status, [...endedStatuses])),
    );
  return !!turn;
};

/** Gives a conversation to one turn until the Go engine stores its end. */
export async function reserveBranch(
  db: LobeChatDatabase,
  owner: BranchOwner,
  topicId: string,
  turnId: string,
  threadId?: string | null,
  request: { historyRev?: number; interactiveStart?: boolean } = {},
  // Saves the reservation together with other changes to the locked row.
  save = (next: BranchHead, current: BranchHead | null) =>
    writeBranch(db, owner, topicId, threadId, current, next),
) {
  const current = await branchHead(db, owner, topicId, threadId, true);
  const row = current ?? initialBranch();
  if (current === undefined)
    throw new TRPCError({ code: 'CONFLICT', message: 'The conversation is gone.' });
  if (row.activeTurnId && (await isGoing(db, row.activeTurnId)))
    conversationBusy(request, 'Another turn owns this conversation.');
  if (request.historyRev !== undefined && row.historyRev !== request.historyRev)
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'Conversation history changed. Refresh the conversation before sending.',
    });
  const next = {
    ...row,
    activeTurnId: turnId,
    generation: row.generation + 1,
    historyRev: row.historyRev + 1,
  };
  if (!(await save(next, current)))
    throw new TRPCError({ code: 'CONFLICT', message: 'Branch changed.' });
  return next;
}
