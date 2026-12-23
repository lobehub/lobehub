import { create } from '@bufbuild/protobuf';
import { readChannelRun } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import { requireLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { hasUnconfirmedDevice } from './channelDevices';
import { appendCommand, scheduleCommand, stopLoopTurn } from './inbox';
import { change } from './mutation';
import { type LockedTurn, revoked, sha256 } from './state';
import { assertStillAuthorized, controlledTurn, readTurn } from './transaction';
import {
  decideForVisitor as decideTurnForVisitor,
  type VisitorDecisionParams,
} from './turn/decide';
import { turnServices } from './turn/services';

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

const matchesReservation = ({ row, state }: LockedTurn, reservation: Reservation) =>
  !!readChannelRun(row.metadata) &&
  row.topicId === reservation.topicId &&
  state.agentShare?.shareId === reservation.shareId;

/** Server-only control. A Channel owns a specific physical writer, never the
 * account or visitor whose credentials started it. Recheck the reservation
 * inside the same fence as the stop. */
export async function stopTurn(db: LobeChatDatabase, turnId: string, caller: StopCaller) {
  if (caller.kind === 'visitor')
    return stopLoopTurn(db, turnId, caller.actorId, {
      shareId: caller.shareId,
      topicId: caller.topicId,
    });

  const deployment = requireLoopDeployment();
  const accepted = await controlledTurn(
    db,
    deployment,
    turnId,
    { ...change('stop', turnId, turnId), finish: true },
    async (turn) => {
      if (!matchesReservation(turn, caller) || !(await caller.holdsWriter(turn.db))) revoked();
      if (turn.state.phase === 'committed' || turn.state.stopRequested) return;
      const commandId = 'channel-stop:' + caller.jobId + ':' + turnId;
      return appendCommand(
        turn,
        create(CommandSchema, { actorId: 'channel:' + caller.channelId, commandId, kind: 'stop' }),
        sha256(commandId),
      );
    },
  );
  scheduleCommand(db, deployment, accepted?.eventId);
  return { operationId: turnId, success: true };
}

/** A terminal model answer alone cannot release an unconfirmed device writer. */
export async function inspectTurn(
  db: LobeChatDatabase,
  turnId: string,
  caller: Reservation | TopicCaller,
) {
  const turn = await readTurn(db, requireLoopDeployment(), turnId);
  const { row, state } = turn;
  const { phase, stopRequested } = state;
  if ('kind' in caller && caller.kind === 'topic') {
    // Login-scoped Channel tools may name their ordinary Topic run. They
    // cannot borrow the identity of a Channel, child or visitor.
    if (
      row.topicId !== caller.topicId ||
      row.userId !== caller.userId ||
      row.agentId !== caller.agentId ||
      (row.workspaceId ?? undefined) !== caller.workspaceId ||
      row.taskId ||
      readChannelRun(row.metadata) ||
      row.appContext?.channelBinding ||
      state.child ||
      state.webhookWake ||
      state.agentShare ||
      state.accessRevoked
    )
      return;
    await assertStillAuthorized(turn);
    return { phase, stopRequested, unknownDeviceOperation: false };
  }
  if (!matchesReservation(turn, caller)) return;
  const { listTurnTools } = await import('./execution');
  const unknownDeviceOperation =
    phase === 'committed' && (await hasUnconfirmedDevice(turn, await listTurnTools(db, turnId)));
  return { phase, stopRequested, unknownDeviceOperation };
}
