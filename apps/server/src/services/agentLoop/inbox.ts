import { create } from '@bufbuild/protobuf';
import type { AgentSenderMetadata, LoopCommandInput, LoopCommandResult } from '@lobechat/types';
import { eq } from 'drizzle-orm';

import { acceptInput, commandKey, commands } from '@/database/models/agentTurn/commands';
import { releaseWait } from '@/database/models/agentTurn/waits';
import type { LobeChatDatabase } from '@/database/type';
import {
  type LoopDeployment,
  requireLoopDeployment,
} from '@/server/modules/AgentLoop/configuration';
import { type Command, CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { change } from './controlReceipt';
import { deliver, enqueue } from './delivery';
import { currentUsage, type MeterStop } from './external/usage';
import { writeOutcome } from './outcome';
import { switchRoute } from './plan';
import { resolveRelay } from './sender';
import { attemptIdFor, encode, fenced, type LockedTurn, reused, scopeKey, sha256 } from './state';
import { acceptAfterSeal } from './successor';
import { assertStillAuthorized, controlledTurn, readPlan, writeState } from './transaction';

export async function replay(
  turn: LockedTurn,
  commandId: string,
  digest: string,
): Promise<LoopCommandResult | undefined> {
  const { db, row } = turn;
  const [entry] = await db
    .select({
      digest: commands.digest,
      seq: commands.seq,
      turnId: commands.turnId,
      successorTurnId: commands.successorTurnId,
    })
    .from(commands)
    .where(eq(commands.id, commandKey(scopeKey(row), commandId)));
  if (!entry) return;
  if ((entry.turnId !== row.id && entry.successorTurnId !== row.id) || entry.digest !== digest)
    reused();
  return { acceptedSeq: entry.seq, duplicate: true, turnId: entry.successorTurnId ?? row.id };
}

export async function appendCommand(
  turn: LockedTurn,
  input: Command,
  digest: string,
  agentSender?: AgentSenderMetadata,
  inline?: { epoch: bigint; signal: AbortSignal },
) {
  const { db, row, state } = turn;
  if (state.phase === 'committed') fenced();
  const seq = state.acceptedSeq + 1;
  input.seq = BigInt(seq);
  input.acceptedAtMs = BigInt(Date.now());
  const [entry] = await acceptInput(db, row, {
    command: encode(CommandSchema, input),
    resultOf: input.kind === 'receipt' ? input.action?.proposal?.actionId : undefined,
    agentSender,
    commandId: input.commandId,
    digest,
    kind: input.kind,
    scopeKey: scopeKey(row),
    seq,
    turnId: row.id,
  });
  if (!entry) reused();
  const parked = state.phase === 'parked';
  if (parked) await releaseWait(db, row.id);
  const next = {
    ...state,
    acceptedSeq: seq,
    // A queued follow-up belongs to a different turn.
    ...(input.kind === 'steer' && { todoCallStreak: undefined }),
    stopRequested: state.stopRequested || input.kind === 'stop',
    ...(parked && {
      waitDurationMs:
        (state.waitDurationMs ?? 0) +
        Math.max(0, Date.now() - (state.waitStartedAtMs ?? Date.now())),
      waitStartedAtMs: undefined,
      phase: 'queued' as const,
      claimId: undefined,
      workerId: undefined,
      leaseUntilMs: undefined,
      generation: state.generation + 1,
    }),
  };
  await writeState(turn, next);
  const kind = parked
    ? 'resume'
    : input.kind === 'receipt'
      ? 'receipt'
      : input.kind === 'expire'
        ? 'expire'
        : 'command';
  // The current owner is already waiting on this authenticated adapter
  // stream. Sync is mandatory before it can use the result. A lost stream
  // still leaves the command and lease watch durable; Park and Commit check
  // acceptedSeq under this same lock. A new owner or callback always wakes.
  const returningToOwner =
    kind === 'receipt' &&
    inline &&
    !inline.signal.aborted &&
    state.phase === 'dispatched' &&
    state.workerId &&
    state.claimId &&
    !state.stopRequested &&
    inline.epoch === BigInt(state.epoch) &&
    (state.leaseUntilMs ?? 0) > Date.now() &&
    (!state.leaseTransfer || state.leaseTransfer.acknowledged === 'ready');
  const eventId = returningToOwner ? undefined : await enqueue(db, row.id, next, kind);
  if (input.kind === 'stop') await enqueue(db, row.id, next, 'cancel-children');
  return { eventId, result: { acceptedSeq: seq, duplicate: false, turnId: row.id } };
}

export async function submitCommand(turn: LockedTurn, input: LoopCommandInput, actorId: string) {
  const { row, state } = turn;
  // A single-model worker has no inbox/Sync protocol. Incrementing its
  // cursor would fence its final Commit forever during a rolling upgrade.
  if (!state.branchId) {
    if (input.kind !== 'stop' || row.workspaceId || row.userId !== actorId) fenced();
    const duplicate = !!state.stopRequested || state.phase === 'committed';
    const result = { acceptedSeq: state.acceptedSeq, duplicate, turnId: row.id };
    if (duplicate) return { eventId: undefined, result };
    const stopped = { ...state, stopRequested: true };
    if (state.phase === 'dispatched') {
      if (!state.claimId) fenced();
      await writeState(turn, stopped);
      return { eventId: await enqueue(turn.db, row.id, stopped, 'stop'), result };
    }
    turn.state = stopped;
    await writeOutcome(
      turn,
      create(ModelResultSchema, {
        attemptId: state.claimId ? attemptIdFor(state.claimId) : undefined,
        finishReason: 'stopped',
      }),
      { commitId: 'stop-before-dispatch', commitDigest: sha256(input.commandId) },
    );
    return { eventId: undefined, result };
  }
  const digest = sha256(JSON.stringify([input, actorId]));
  const prior = await replay(turn, input.commandId, digest);
  if (prior) return { eventId: undefined, result: prior };
  await assertStillAuthorized(turn);
  if (input.generation !== undefined && input.generation !== state.generation) fenced();
  if (state.stopRequested || (state.phase === 'committed' && input.kind !== 'followUp')) fenced();
  // The device controls sampling and its native session. A new send must
  // receive a fresh server-authorized delegation, never replay the old one.
  if (state.external && input.kind !== 'stop') fenced();
  if (input.kind === 'switch') {
    await switchRoute(turn, await readPlan(turn), input.model, input.provider);
  }
  const sourceOperationId = input.kind === 'followUp' ? input.sourceOperationId : undefined;
  if (sourceOperationId && (actorId !== row.userId || state.agentShare || !row.agentId)) fenced();
  const sender =
    sourceOperationId && row.agentId
      ? await resolveRelay(turn.db, row, row.agentId, sourceOperationId)
      : undefined;
  const command = create(CommandSchema, {
    actorId,
    commandId: input.commandId,
    kind: input.kind,
    ...('text' in input && {
      text: input.text,
      messageId: 'msg_' + sha256(JSON.stringify([row.id, input.commandId])).slice(0, 18),
    }),
    ...(input.kind === 'switch' && { model: input.model, provider: input.provider }),
  });
  return state.phase === 'committed'
    ? acceptAfterSeal(turn, command, digest, sender)
    : appendCommand(turn, command, digest, sender);
}

export function scheduleCommand(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  eventId?: string,
) {
  if (eventId) afterUnscoped(() => deliver(db, deployment, eventId));
}

export async function stopLoopTurn(
  db: LobeChatDatabase,
  turnId: string,
  actorId: string,
  visitor?: { shareId: string; topicId: string },
) {
  const deployment = requireLoopDeployment();
  const accepted = await controlledTurn(
    db,
    deployment,
    turnId,
    { ...change('stop', turnId, turnId), finish: true },
    async (turn) => {
      if (
        visitor
          ? turn.state.agentShare?.shareId !== visitor.shareId ||
            turn.state.agentShare.visitorUserId !== actorId ||
            turn.row.topicId !== visitor.topicId
          : !!turn.state.agentShare
      )
        fenced();
      if (turn.state.phase === 'committed' || turn.state.stopRequested) return;
      return submitCommand(turn, { commandId: 'stop:' + turnId, kind: 'stop' }, actorId);
    },
  );
  scheduleCommand(db, deployment, accepted?.eventId);
  return { success: true, operationId: turnId };
}

/** Internal services can only interrupt turns owned by their authenticated
 * principal. Workspace management and visitor requests have dedicated guards. */
export async function stopOwnedTurn(
  db: LobeChatDatabase,
  turnId: string,
  owner: { userId: string; workspaceId?: string },
  scope: { topicId?: string; threadId?: string },
  meter?: MeterStop,
) {
  const deployment = requireLoopDeployment();
  const accepted = await controlledTurn(
    db,
    deployment,
    turnId,
    { ...change('stop', turnId, turnId), finish: true },
    async (turn) => {
      const { row, state } = turn;
      if (
        row.userId !== owner.userId ||
        (row.workspaceId ?? undefined) !== owner.workspaceId ||
        state.agentShare ||
        (scope.topicId && scope.topicId !== row.topicId) ||
        (scope.threadId && scope.threadId !== row.threadId)
      )
        fenced();
      if (state.phase === 'committed' || state.stopRequested) return;
      if (meter && !(await currentUsage(turn, meter))) return;
      return submitCommand(turn, { commandId: 'stop:' + turnId, kind: 'stop' }, owner.userId);
    },
    undefined,
    meter?.serialize,
  );
  scheduleCommand(db, deployment, accepted?.eventId);
  return { success: true, operationId: turnId };
}
