import { readChannelRun } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { assertOperationVisibleToCaller } from '@/server/routers/lambda/_helpers/operationReadGuard';

import { type HostOperation, isEnded } from './host/operation';
import { findTurn, turnNotFound, visitorOf } from './turn/access';
import {
  decideForVisitor as decideTurnForVisitor,
  type VisitorDecisionParams,
} from './turn/decide';
import { turnServices } from './turn/services';
import { stopForVisitor, stopTurn as stop } from './turn/stop';

export { negotiate } from './capabilities';
export { registeredPresence } from './deviceDiscovery';
export { currentGoSnapshot, currentGoSnapshots } from './traceArchive/authority';
export { issueVisitorTicket } from './visitor';
export { workspaceDeviceFeature, workspaceDeviceGrant } from './workspaceDevice';
export { reviewsPending } from '@/database/models/agentTurn/approvals';
export {
  readLoopDeployment,
  requireLoopDeployment,
} from '@/server/modules/AgentLoop/configuration';

export const decideForVisitor = (db: LobeChatDatabase, params: VisitorDecisionParams) =>
  decideTurnForVisitor(turnServices(db), params);

type Reservation = { shareId?: string; topicId: string };
type TopicCaller = {
  kind: 'topic';
  userId: string;
  agentId: string;
  topicId: string;
  workspaceId?: string;
};
type StopCaller =
  | { kind: 'visitor'; actorId: string; shareId: string; topicId: string }
  | (Reservation & {
      kind: 'channel';
      channelId: string;
      jobId: string;
      holdsWriter: (db: LobeChatDatabase) => Promise<boolean>;
    });

const matchesReservation = (operation: HostOperation, reservation: Reservation) =>
  !!readChannelRun(operation.metadata) &&
  operation.topicId === reservation.topicId &&
  visitorOf(operation)?.shareId === reservation.shareId;

/** Server-only control. A Channel owns a specific physical writer, never the
 * account or visitor whose credentials started it. */
export async function stopTurn(db: LobeChatDatabase, turnId: string, caller: StopCaller) {
  if (caller.kind === 'visitor') return stopForVisitor(db, turnId, caller);

  const { channelId, holdsWriter, jobId } = caller;
  if (!matchesReservation(await findTurn(db, turnId), caller) || !(await holdsWriter(db)))
    throw turnNotFound();
  await stop(turnServices(db), turnId, {
    actorId: `channel:${channelId}`,
    signalId: `channel-stop:${jobId}:${turnId}`,
  });
  return { operationId: turnId, success: true };
}

/** Whether a device may still be working for a turn that has ended. */
async function hasUnconfirmedDevice(db: LobeChatDatabase, { id, topicId }: HostOperation) {
  if (!topicId) return true;
  const [open] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, topicId),
        eq(messages.role, 'tool'),
        sql`${messages.metadata}->>'operationId' = ${id}`,
        sql`${messages.metadata}#>>'{loopAction,unconfirmed}' = 'true'`,
      ),
    )
    .limit(1);
  return !!open;
}

const phases: Record<string, string> = { running: 'dispatched' };

/** A terminal model answer alone cannot release an unconfirmed device writer. */
export async function inspectTurn(
  db: LobeChatDatabase,
  turnId: string,
  caller: Reservation | TopicCaller,
): Promise<{ phase: string; stopRequested: boolean; unknownDeviceOperation: boolean } | undefined> {
  const operation = await findTurn(db, turnId);
  const ofTopic = 'kind' in caller && caller.kind === 'topic';
  if (ofTopic) {
    // Login-scoped Channel tools may name their ordinary Topic run. They
    // cannot borrow the identity of a Channel, child or visitor.
    const { agentId, appContext, metadata, parentOperationId, taskId, topicId } = operation;
    const loop = metadata?.loop as { accessRevoked?: boolean; webhookWake?: unknown } | undefined;
    if (
      topicId !== caller.topicId ||
      operation.userId !== caller.userId ||
      agentId !== caller.agentId ||
      (operation.workspaceId ?? undefined) !== caller.workspaceId ||
      taskId ||
      parentOperationId ||
      readChannelRun(metadata) ||
      appContext?.channelBinding ||
      loop?.webhookWake ||
      loop?.accessRevoked ||
      visitorOf(operation)
    )
      return;
    const { userId, workspaceId } = caller;
    await assertOperationVisibleToCaller({ db, operationId: turnId, userId, workspaceId });
  } else if (!matchesReservation(operation, caller)) return;

  if (isEnded(operation))
    return {
      phase: 'committed',
      stopRequested: false,
      unknownDeviceOperation: !ofTopic && (await hasUnconfirmedDevice(db, operation)),
    };
  const { found, phase } = await turnServices(db).view({ turnId, visibility: 'owner' });
  return {
    phase: found ? (phases[phase] ?? phase) : 'queued',
    stopRequested: false,
    unknownDeviceOperation: false,
  };
}
