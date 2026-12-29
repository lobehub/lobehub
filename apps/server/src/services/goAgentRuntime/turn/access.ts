import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { assertOperationVisibleToCaller } from '@/server/routers/lambda/_helpers/operationReadGuard';
import {
  assertCanControlOperation,
  assertCanUseAgentRunConversation,
} from '@/server/routers/lambda/aiAgent/guards';

import type { HostOperation } from '../host/operation';

export interface TurnCaller {
  userId: string;
  workspaceId?: string | null;
}

export const turnNotFound = () =>
  new TRPCError({ code: 'NOT_FOUND', message: 'Operation not found' });

/** Whoever uses a shared agent. Undefined for any other turn. */
export function visitorOf({ metadata }: Pick<HostOperation, 'metadata'>) {
  const loop = metadata?.loop as
    { agentShare?: { shareId: string; visitorUserId: string } } | undefined;
  return loop?.agentShare;
}

export async function findTurn(db: LobeChatDatabase, turnId: string): Promise<HostOperation> {
  const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
  if (!row) throw turnNotFound();
  return row;
}

/**
 * Reads a turn for somebody who watches it, or with `control` acts on it. The
 * turns of visitors are only reached through their share. Members of a
 * workspace see less than the user who started the turn.
 */
export async function openTurn(
  db: LobeChatDatabase,
  turnId: string,
  caller: TurnCaller,
  { control = false }: { control?: boolean } = {},
): Promise<{ operation: HostOperation; scope: 'owner' | 'workspace' }> {
  const operation = await findTurn(db, turnId);
  const { topicId, userId, workspaceId } = operation;
  if (visitorOf(operation) || (caller.workspaceId ?? null) !== workspaceId) throw turnNotFound();
  const params = { db, operationId: turnId, userId: caller.userId, workspaceId };
  await (control
    ? assertCanControlOperation({ ...params, requireKnownOperation: true })
    : assertOperationVisibleToCaller(params));
  await assertCanUseAgentRunConversation({ ...params, topicId });
  return { operation, scope: userId === caller.userId ? 'owner' : 'workspace' };
}

/** A turn only the user who started it may touch. */
export async function openOwnTurn(db: LobeChatDatabase, turnId: string, caller: TurnCaller) {
  const { operation, scope } = await openTurn(db, turnId, caller, { control: true });
  if (scope !== 'owner') throw turnNotFound();
  return operation;
}
