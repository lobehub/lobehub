import { Code, ConnectError } from '@connectrpc/connect';
import { SignalStatus } from '@lobechat/proto/agent-runtime/signal';

import type { LobeChatDatabase } from '@/database/type';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

import { findTurn, turnNotFound, visitorOf } from './access';
import { endLeftTurn } from './leftTurn';
import { type TurnServices, turnServices } from './services';
import { endUnstarted } from './unstarted';

export type StopServices = Pick<TurnServices, 'db' | 'report' | 'signal'>;

/**
 * Stops one turn, whatever it is doing. It may still take a moment to end. A
 * turn that has ended keeps its result.
 */
export async function stopTurn(
  { db, report, signal }: StopServices,
  turnId: string,
  {
    actorId,
    reason = 'user_stopped',
    signalId = `stop:${turnId}`,
  }: { actorId: string; reason?: string; signalId?: string },
) {
  // Go may take the turn right after it said that it has no record of it.
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await signal({
      actorId,
      kind: { case: 'stop', value: { reason } },
      signalId,
      turnId,
    });
    if (response) {
      if (
        [SignalStatus.ACCEPTED, SignalStatus.DUPLICATE, SignalStatus.TURN_ENDED].includes(
          response.status,
        )
      )
        return;
      throw new Error(`The turn did not take the stop: ${response.status}`);
    }
    if (await endUnstarted(db, turnId, report)) return;
  }
  throw new ConnectError('The turn cannot be reached', Code.Unavailable);
}

/** Without the Go engine nobody runs the turn, so it ends here. */
const stop = (db: LobeChatDatabase, turnId: string, actorId: string) =>
  readGoAgentRuntimeDeployment()
    ? stopTurn(turnServices(db), turnId, { actorId })
    : endLeftTurn(db, turnId);

const stopped = (operationId: string) => ({ operationId, success: true });

/** For a user the caller has let act on the operation. */
export async function stopForUser(db: LobeChatDatabase, turnId: string, actorId: string) {
  if (visitorOf(await findTurn(db, turnId))) throw turnNotFound();
  await stop(db, turnId, actorId);
  return stopped(turnId);
}

export async function stopForVisitor(
  db: LobeChatDatabase,
  turnId: string,
  { actorId, shareId, topicId }: { actorId: string; shareId: string; topicId: string },
) {
  const operation = await findTurn(db, turnId);
  const visitor = visitorOf(operation);
  if (
    visitor?.shareId !== shareId ||
    visitor.visitorUserId !== actorId ||
    operation.topicId !== topicId
  )
    throw turnNotFound();
  await stop(db, turnId, actorId);
  return stopped(turnId);
}

/** Services stop the turns of the user they work for, and no other. */
export async function stopOwn(
  db: LobeChatDatabase,
  turnId: string,
  owner: { userId: string; workspaceId?: string },
  scope: { threadId?: string; topicId?: string },
) {
  const operation = await findTurn(db, turnId);
  if (
    operation.userId !== owner.userId ||
    (operation.workspaceId ?? undefined) !== owner.workspaceId ||
    visitorOf(operation) ||
    (scope.topicId && scope.topicId !== operation.topicId) ||
    (scope.threadId && scope.threadId !== operation.threadId)
  )
    throw turnNotFound();
  await stop(db, turnId, owner.userId);
  return stopped(turnId);
}
