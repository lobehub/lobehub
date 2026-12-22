import { create } from '@bufbuild/protobuf';
import { and, eq, isNull } from 'drizzle-orm';

import { agentLoopOutbox } from '@/database/schemas';
import {
  LeaseTransferSchema,
  type TransferReceipt,
} from '@/server/modules/AgentLoop/proto/control_pb';
import type { AcquireRequest } from '@/server/modules/AgentLoop/proto/loop_pb';

import { enqueue } from './delivery';
import { retireSnapshots } from './snapshotRegistry';
import { fenced, invalid, type LockedTurn, type LoopState, queueTimeoutMs } from './state';
import { writeState } from './transaction';

// A heartbeat arrives before expiry. No per-step control RPC is required.
// A local-journal worker never claims this capability, so its existing
// shutdown, timeout and in-place recovery behavior is unchanged.
const localLeaseMs = 15 * 60_000;
export const sharedLeaseMs = queueTimeoutMs;
export const ownerLifetime = (state: LoopState) =>
  state.checkpointStoreId ? sharedLeaseMs : localLeaseMs;

export function selectStore(state: LoopState, request: AcquireRequest) {
  if (!state.branchId) return;
  const proposed = request.checkpointStoreId || undefined;
  if (
    proposed &&
    (proposed !== state.deploymentId || !request.capabilities.includes('checkpoint.redis.v1'))
  )
    fenced();
  if ((state.leaseTransfer || state.phase !== 'queued') && state.checkpointStoreId !== proposed)
    fenced();
  return proposed;
}

export function previousOwner(state: LoopState) {
  const old = state.leaseTransfer;
  if (!old || !state.checkpointStoreId) return;
  return create(LeaseTransferSchema, {
    checkpointStoreId: state.checkpointStoreId,
    priorEpoch: BigInt(old.priorEpoch),
    priorGeneration: BigInt(old.priorGeneration),
    priorClaimId: old.priorClaimId,
    lastAttemptId: old.lastAttemptId ?? '',
  });
}

// The locked turn cannot have a future lease yet. Retire all pending
// deadlines, including one from a sweep whose acknowledgement was lost.
export function retireLease({ db, row, state }: LockedTurn) {
  return db.$with('retired_lease').as(
    db
      .update(agentLoopOutbox)
      .set({ ackAt: new Date() })
      .where(
        and(
          eq(agentLoopOutbox.deploymentId, state.deploymentId),
          eq(agentLoopOutbox.turnId, row.id),
          eq(agentLoopOutbox.kind, 'watch'),
          isNull(agentLoopOutbox.ackAt),
        ),
      )
      .returning({ id: agentLoopOutbox.id }),
  );
}

// Called under the PostgreSQL operation lock only after the old lease is
// expired. Moving to queued invalidates every old dispatch immediately. The
// next Acquire increments epoch. Losing another worker before its receipt
// keeps the original source, never a half-imported destination.
export async function transferExpired(turn: LockedTurn) {
  const { state, row, db } = turn;
  if (
    !state.branchId ||
    state.startPending ||
    state.stopRequested ||
    (state.leaseTransfers ?? 0) >= 3 ||
    state.leaseTransfer?.acknowledged === 'missing'
  )
    return false;
  const queued = state.phase === 'queued';
  if (!queued && (!state.checkpointStoreId || !state.claimId || !state.epoch)) return false;
  const leaseTransfer =
    queued || (state.leaseTransfer && !state.leaseTransfer.acknowledged)
      ? state.leaseTransfer
      : {
          priorGeneration: state.generation,
          priorEpoch: state.epoch,
          priorClaimId: state.claimId!,
          lastAttemptId:
            state.phase === 'dispatched' ? state.attemptId : state.leaseTransfer?.lastAttemptId,
        };
  const next: LoopState = {
    ...state,
    leaseTransfer,
    leaseTransfers: (state.leaseTransfers ?? 0) + 1,
    generation: state.generation + 1,
    claimId: undefined,
    workerId: undefined,
    leaseUntilMs: Date.now() + sharedLeaseMs,
    phase: 'queued',
  };
  await writeState(turn, next);
  await enqueue(db, row.id, next, 'resume');
  return true;
}

export async function acknowledgeTransfer(turn: LockedTurn, receipt: TransferReceipt) {
  const { state } = turn;
  const prior = state.leaseTransfer;
  if (!prior || receipt.priorEpoch !== BigInt(prior.priorEpoch)) fenced();
  if (receipt.traceSeq > BigInt(Number.MAX_SAFE_INTEGER)) invalid();
  const seq = Number(receipt.traceSeq);
  const result = receipt.recovered ? 'ready' : 'missing';
  if (prior.acknowledged) {
    if (prior.acknowledged !== result || prior.coveredTrace !== seq) fenced();
    return;
  }
  if (
    seq < state.traceSeq ||
    (seq && state.tracePolicy !== 'full') ||
    (!receipt.recovered && seq !== state.traceSeq)
  )
    fenced();
  await retireSnapshots(turn.db, turn.row.id, state.deploymentId, {
    generation: state.generation,
    revision: 0,
  });
  await writeState(turn, {
    ...state,
    traceSeq: seq,
    leaseTransfer: { ...prior, coveredTrace: seq, acknowledged: result },
  });
}
