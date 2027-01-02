import { readChannelRun } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

import { type HostOperation, isEnded } from './host/operation';
import { findTurn, turnNotFound, visitorOf } from './turn/access';
import {
  decideForVisitor as decideTurnForVisitor,
  type VisitorDecisionParams,
} from './turn/decide';
import { isTurn } from './turn/identity';
import { turnServices } from './turn/services';
import { stopForVisitor, stopOrEnd } from './turn/stop';

export {
  type HarnessActor,
  HarnessChangeError,
  type HarnessChangeRefusal,
  readTopicHarness,
  setAgentHarness,
  type SetAgentHarnessResult,
  switchTopicHarness,
  type TopicHarnessState,
} from './harness';
export {
  drawRound,
  engineJudge,
  nextEngineOf,
  readHarnessSetting,
  rolloutRound,
} from './nextEngine';
export {
  newTopicHarness,
  newTopicOutcome,
  rolloutObstacle,
  unsupportedRequest,
} from './start/support';
export { issueVisitorTicket } from './visitor';
export { admitsNewTopics } from '@/server/modules/GoAgentRuntime/admission';
export { requireGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

/** Whether the Go engine runs this operation, and this server reaches it. */
export const runsOnGo = (operationId: string) =>
  isTurn(operationId) && !!readGoAgentRuntimeDeployment();

export const decideForVisitor = (db: LobeChatDatabase, params: VisitorDecisionParams) =>
  decideTurnForVisitor(turnServices(db), params);

type Reservation = {
  shareId?: string;
  /**
   * The turn was started in its topic by a person and answers a Channel all the same. It carries
   * no dispatcher's mark (`readChannelRun`), so the caller must have checked that itself.
   */
  startedInTopic?: boolean;
  topicId: string;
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
  (reservation.startedInTopic || !!readChannelRun(operation.metadata)) &&
  operation.topicId === reservation.topicId &&
  visitorOf(operation)?.shareId === reservation.shareId;

/** Server-only control. A Channel owns a specific physical writer, never the
 * account or visitor whose credentials started it. */
export async function stopTurn(db: LobeChatDatabase, turnId: string, caller: StopCaller) {
  if (caller.kind === 'visitor') return stopForVisitor(db, turnId, caller);

  const { channelId, holdsWriter, jobId } = caller;
  if (!matchesReservation(await findTurn(db, turnId), caller) || !(await holdsWriter(db)))
    throw turnNotFound();
  await stopOrEnd(db, turnId, {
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
        sql`${messages.metadata}#>>'{turnAction,unconfirmed}' = 'true'`,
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
  reservation: Reservation,
): Promise<{ phase: string; stopRequested: boolean; unknownDeviceOperation: boolean } | undefined> {
  const operation = await findTurn(db, turnId);
  if (!matchesReservation(operation, reservation)) return;

  if (isEnded(operation))
    return {
      phase: 'committed',
      stopRequested: false,
      unknownDeviceOperation: await hasUnconfirmedDevice(db, operation),
    };
  const { found, phase } = readGoAgentRuntimeDeployment()
    ? await turnServices(db).view({ turnId, visibility: 'owner' })
    : { found: false, phase: '' };
  return {
    phase: found ? (phases[phase] ?? phase) : 'queued',
    stopRequested: false,
    unknownDeviceOperation: false,
  };
}
