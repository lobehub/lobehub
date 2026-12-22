import { create, toBinary } from '@bufbuild/protobuf';
import type { AgentSenderMetadata, LoopCommandInput, LoopCommandResult } from '@lobechat/types';
import { eq } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  type LoopDeployment,
  requireLoopDeployment,
} from '@/server/modules/AgentLoop/configuration';
import { type Command, CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { enqueue } from './delivery';
import { bindRuntime, connection, records } from './execution';
import { readWait, releaseWait } from './execution/waits';
import { change } from './mutation';
import { writeOutcome } from './outcome';
import { prepareSwitch } from './plan';
import { fenced, type LockedTurn, reused, sha256 } from './state';
import {
  assertStillAuthorized,
  controlledTurn,
  lockBranch,
  readPlan,
  readTurn,
  writeState,
} from './transaction';

export async function replay(
  turn: LockedTurn,
  commandId: string,
  digest: string,
): Promise<LoopCommandResult | undefined> {
  const { db, row } = turn;
  const record = await records(db, row.id).get<{ digest: string; seq: number; turnId: string }>(
    'command',
    commandId,
  );
  if (!record) return;
  const { data } = record;
  if (data.digest !== digest) reused();
  return { acceptedSeq: data.seq, duplicate: true, turnId: data.turnId };
}

export async function appendCommand(
  turn: LockedTurn,
  input: Command,
  digest: string,
  _sender?: AgentSenderMetadata,
  _inline?: { epoch: bigint; signal: AbortSignal },
) {
  const { db, row, state } = turn;
  if (state.phase === 'committed') fenced();
  const lateRejection =
    input.kind === 'decision' &&
    input.action?.status === 'rejected' &&
    input.action.proposal?.originTurn !== row.id;
  const parked = state.phase === 'parked' && input.kind !== 'followUps' && !lateRejection;
  const result = await connection(db).dispatch.append({
    turnId: row.id,
    command: input,
    digest,
    generation: BigInt(state.generation),
    wake: parked,
  });
  if (result.sealed) fenced();
  const seq = Number(result.acceptedSeq);
  // The worker may have durably accepted a command before the previous
  // caller could update the wait projection. A replay of an old command
  // must never release a later wait.
  const resume =
    parked &&
    (!result.duplicate ||
      seq > ((await readWait(db, row.id))?.seenSeq ?? Number(turn.runtime?.seenSeq ?? 0n)));
  if (!result.duplicate || resume || input.kind === 'stop') {
    if (resume) {
      await releaseWait(db, row.id);
      await db
        .update(agentOperations)
        .set({ status: 'running', updatedAt: new Date() })
        .where(eq(agentOperations.id, row.id));
    }
    await writeState(turn, {
      ...state,
      acceptedSeq: Math.max(state.acceptedSeq, seq),
      stopRequested: state.stopRequested || input.kind === 'stop',
      ...(resume && {
        waitDurationMs:
          (state.waitDurationMs ?? 0) +
          Math.max(0, Date.now() - (state.waitStartedAtMs ?? Date.now())),
        waitStartedAtMs: undefined,
        phase: 'queued' as const,
        claimId: undefined,
        workerId: undefined,
        leaseUntilMs: undefined,
      }),
    });
    if (input.kind === 'stop') await enqueue(db, row.id, turn.state, 'cancel-children');
  }
  const history = records(db, row.id);
  const prior = await history.get<{ digest: string }>('command', input.commandId);
  if (prior && prior.data.digest !== digest && input.kind !== 'receipt') reused();
  if (!prior) await history.write('command', input.commandId, { digest, seq, turnId: row.id });
  return {
    eventId: undefined as string | undefined,
    result: { acceptedSeq: seq, duplicate: result.duplicate, turnId: row.id },
  };
}

export async function notifyFollowUp(
  db: LobeChatDatabase,
  operationId: string,
  entryId: string,
  userId: string,
  kind: 'steer' | 'queue',
) {
  const id = 'followUps:' + sha256(JSON.stringify([operationId, entryId, kind]));
  const response = await connection(db).dispatch.append({
    turnId: operationId,
    command: { commandId: id, kind: 'followUps', actorId: userId },
    digest: sha256(id),
    wake: false,
  });
  return response.sealed ? ('sealed' as const) : ('accepted' as const);
}

function assertActor({ row, state }: LockedTurn, actorId: string) {
  if (!row.workspaceId && actorId !== (state.agentShare?.visitorUserId ?? row.userId)) fenced();
}

export async function submitCommand(turn: LockedTurn, input: LoopCommandInput, actorId: string) {
  const { state } = turn;
  assertActor(turn, actorId);
  const digest = sha256(JSON.stringify([input, actorId]));
  const prior = await replay(turn, input.commandId, digest);
  if (prior) return { eventId: undefined, result: prior };
  await assertStillAuthorized(turn);
  if (input.generation !== undefined && input.generation !== state.generation) fenced();
  if (state.phase === 'committed' || (state.external && input.kind !== 'stop')) fenced();
  if (state.stopRequested) {
    if (input.kind !== 'stop') fenced();
    const stored = await connection(turn.db).dispatch.inspect({
      turnId: turn.row.id,
      commandId: input.commandId,
    });
    if (!stored.duplicate) fenced();
  }
  const command = create(CommandSchema, {
    actorId,
    commandId: input.commandId,
    kind: input.kind,
    ...(input.kind === 'switch' && { model: input.model, provider: input.provider }),
  });
  const publish =
    input.kind === 'switch'
      ? await prepareSwitch(turn, await readPlan(turn), input.model, input.provider)
      : undefined;
  const accepted = await appendCommand(turn, command, digest);
  if (publish && !accepted.result.duplicate) {
    if (turn.runtime) turn.runtime.latestSwitch = command;
    await publish();
  }
  return accepted;
}

// A committed approval is durable in the intervention ledger. Missing wake
// notifications are discovered by the same reconciliation scan.
export function scheduleCommand(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  eventId?: string,
) {
  if (!eventId) return;
  bindRuntime(db, deployment);
  afterUnscoped(async () => {
    const { deliverDecision } = await import('./successor');
    await deliverDecision(db, deployment, eventId).catch(() =>
      console.warn('[AgentLoop] Decision delivery deferred'),
    );
  });
}

const neverStarted = ({ runtime, state }: LockedTurn) =>
  !runtime?.found && !state.epoch && state.phase === 'queued';

// The worker cannot queue a command for a turn it has not received. Finish it
// here instead. A Start still in flight finds the committed row at Acquire.
async function closeUnstarted(db: LobeChatDatabase, deployment: LoopDeployment, turnId: string) {
  return db.transaction(async (tx) => {
    const inner = tx as unknown as LobeChatDatabase;
    await lockBranch(inner, turnId);
    const turn = await readTurn(inner, deployment, turnId, true);
    if (!neverStarted(turn)) return false;
    const result = create(ModelResultSchema, { finishReason: 'stopped' });
    await writeOutcome(turn, result, {
      commitDigest: sha256(toBinary(ModelResultSchema, result)),
      commitId: 'stop-before-start',
    });
    return true;
  });
}

/** Stop one turn whatever its phase. `authorize` runs under the turn lock. */
export async function stopTurn(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  actorId: string,
  commandId: string,
  authorize: (turn: LockedTurn) => void,
) {
  const submit = () =>
    controlledTurn(
      db,
      deployment,
      turnId,
      { ...change('stop', turnId, turnId), finish: true },
      async (turn) => {
        authorize(turn);
        if (turn.state.phase === 'committed' || turn.state.stopRequested) return;
        if (neverStarted(turn)) {
          assertActor(turn, actorId);
          return 'unstarted' as const;
        }
        return submitCommand(turn, { commandId, kind: 'stop' }, actorId);
      },
    );
  let accepted = await submit();
  if (accepted === 'unstarted') {
    if (await closeUnstarted(db, deployment, turnId)) return;
    accepted = await submit();
  }
  if (accepted === 'unstarted') fenced();
  scheduleCommand(db, deployment, accepted?.eventId);
}

export async function stopLoopTurn(
  db: LobeChatDatabase,
  turnId: string,
  actorId: string,
  visitor?: { shareId: string; topicId: string },
) {
  await stopTurn(db, requireLoopDeployment(), turnId, actorId, 'stop:' + turnId, (turn) => {
    if (
      visitor
        ? turn.state.agentShare?.shareId !== visitor.shareId ||
          turn.state.agentShare.visitorUserId !== actorId ||
          turn.row.topicId !== visitor.topicId
        : !!turn.state.agentShare
    )
      fenced();
  });
  return { success: true, operationId: turnId };
}

/** Internal services can only interrupt turns owned by their authenticated
 * principal. Workspace management and visitor requests have dedicated guards. */
export async function stopOwnedTurn(
  db: LobeChatDatabase,
  turnId: string,
  owner: { userId: string; workspaceId?: string },
  scope: { topicId?: string; threadId?: string },
) {
  await stopTurn(
    db,
    requireLoopDeployment(),
    turnId,
    owner.userId,
    'stop:' + turnId,
    ({ row, state }) => {
      if (
        row.userId !== owner.userId ||
        (row.workspaceId ?? undefined) !== owner.workspaceId ||
        state.agentShare ||
        (scope.topicId && scope.topicId !== row.topicId) ||
        (scope.threadId && scope.threadId !== row.threadId)
      )
        fenced();
    },
  );
  return { success: true, operationId: turnId };
}
