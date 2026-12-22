import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { and, eq, inArray } from 'drizzle-orm';

import {
  acquireAgentRunSlot,
  releaseAgentRunSlot,
  renewAgentRunSlot,
} from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { actionKey, toolRequests } from '@/database/models/agentTurn/toolRequests';
import { waitDigest } from '@/database/models/agentTurn/waits';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type ParkRequest,
  ParkRequestSchema,
  ParkResponseSchema,
  RecoverySchema,
  type SyncRequest,
  SyncResponseSchema,
} from '@/server/modules/AgentLoop/proto/control_pb';
import {
  type AcquireRequest,
  AcquireResponseSchema,
  type CommitRequest,
  CommitResponseSchema,
  ModelResultSchema,
  RecoveryDeltaSchema,
  type StreamModelRequest,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { VersionsSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { hostPhase, hostSpan } from '@/server/utils/loopHostObservation';

import { loadActions } from './actionState';
import { freezeSettlement, markSettled } from './admission';
import { reserveAttempt } from './attempts';
import { scheduleWait } from './deadlines';
import { scheduleWatch } from './delivery';
import { loadSpine } from './history';
import type { HistoryOmissions } from './historyOmissions';
import {
  acknowledgeTransfer,
  ownerLifetime,
  previousOwner,
  selectStore,
  sharedLeaseMs,
  transferExpired,
} from './leaseTransfer';
import { releasePrefix } from './modelInput';
import { closeIfRevoked, writeOutcome } from './outcome';
import { parkedView } from './parkedView';
import { forgetPlan } from './planProjection';
import { controlFeature } from './protocol';
import { refreshPlan } from './sourceRefresh';
import { PlanChanged } from './sources';
import {
  assertEpoch,
  assertRevision,
  attemptIdFor,
  conflict,
  encode,
  fenced,
  finalEventId,
  invalid,
  type LockedTurn,
  reused,
  revoked,
  sha256,
} from './state';
import {
  assertStillAuthorized,
  controlledTurn,
  readCommands,
  readTurn,
  withLockedTurn,
  writeState,
} from './transaction';
import { restoreWait, saveWait } from './waitRecovery';

export const abandonmentMs = 60 * 60 * 1000;
const slotRenewalMs = 75_000;
function usesSlot({ row, state }: LockedTurn) {
  return !row.workspaceId && !state.agentShare && state.slotMode !== 'exempt';
}

async function loadRecovery(turn: LockedTurn) {
  const { state } = turn;
  const checkpoint = await restoreWait(turn);
  const actions = await loadActions(turn);
  if (!checkpoint && !actions.length && state.acceptedSeq === 1 && !state.leaseTransfer) return;
  const recovery =
    checkpoint ??
    create(RecoverySchema, {
      causeId: state.causeId,
      lastApplied: 1n,
      nextRun: 1,
    });
  if (state.leaseTransfer) recovery.traceSeq = BigInt(state.traceSeq);
  recovery.actions = actions;
  recovery.commands = await readCommands(turn, recovery.lastApplied);
  return recovery;
}

/** One lock per operation. No provider or external tool runs inside this transaction. */
export class TurnStore {
  constructor(
    private db: LobeChatDatabase,
    private deployment: LoopDeployment,
  ) {}

  private locked<T>(turnId: string, callback: (turn: LockedTurn) => Promise<T>) {
    return hostPhase('turn.transaction', () =>
      withLockedTurn(this.db, this.deployment, turnId, callback),
    );
  }

  async acquire(request: AcquireRequest) {
    const { claimId, generation, turnId, workerId } = request;
    if (!claimId || !workerId || claimId.length > 128 || workerId.length > 128) invalid();
    let firstClaim: { accepted: number; claimed?: number } | undefined;
    const acquired = await controlledTurn(
      this.db,
      this.deployment,
      turnId,
      {
        kind: 'acquire',
        id: turnId + '/' + claimId,
        digest: sha256(JSON.stringify([turnId, claimId, workerId, String(generation)])),
      },
      async (turn) => {
        const { row } = turn;
        let { state } = turn;
        if (state.phase === 'committed')
          return create(AcquireResponseSchema, { settled: true, turnId });
        if (
          generation !== BigInt(state.generation) ||
          state.startPending ||
          row.status !== 'idle' ||
          !row.topicId ||
          !row.agentId ||
          !row.model ||
          !row.provider
        )
          fenced();
        const fresh = state.phase === 'queued';
        if (
          !fresh &&
          (state.phase !== 'claimed' ||
            state.claimId !== claimId ||
            state.workerId !== workerId ||
            (state.leaseUntilMs && state.leaseUntilMs <= Date.now()))
        )
          fenced();
        if (!fresh) await assertStillAuthorized(turn);
        else if (await closeIfRevoked(turn)) return;
        const plan = state.branchId
          ? await hostPhase('plan.refresh', () => refreshPlan(turn, this.deployment))
          : undefined;
        state = turn.state;
        if (
          (state.control && !request.capabilities.includes(controlFeature)) ||
          (plan && plan.features.some((key) => !request.capabilities.includes(key)))
        ) {
          throw new ConnectError('UNSUPPORTED_PLAN', Code.FailedPrecondition);
        }
        const epoch = fresh ? state.epoch + 1 : state.epoch;
        const historyOmissions: HistoryOmissions | undefined =
          fresh && plan?.tracePolicy === 'full' && !state.agentShare ? {} : undefined;
        const systemRole =
          plan?.materials
            .filter((item) => item.kind === 'system')
            .map((item) => item.text)
            .join('\n\n') ?? state.systemRole;
        const input = create(StreamModelRequestSchema, {
          attemptId: attemptIdFor(claimId),
          epoch: BigInt(epoch),
          messages: state.external
            ? []
            : await hostPhase('history.load', () => loadSpine({ ...turn, historyOmissions }, plan)),
          model: plan?.route?.model ?? row.model,
          provider: plan?.route?.provider ?? row.provider,
          systemRole,
          turnId,
        });
        const inputDigest = sha256(toBinary(StreamModelRequestSchema, input));
        if (!fresh && state.inputDigest && state.inputDigest !== inputDigest) fenced();
        const checkpointStoreId = selectStore(state, request);
        const leaseUntilMs = fresh
          ? Date.now() + ownerLifetime({ ...state, checkpointStoreId })
          : state.leaseUntilMs;
        if (plan) {
          plan.leaseUntilMs = BigInt(leaseUntilMs ?? 0);
          plan.generation = generation;
        }
        const recovery = plan
          ? await hostPhase('recovery.load', () => loadRecovery(turn))
          : undefined;
        if (fresh) {
          if (
            plan &&
            usesSlot(turn) &&
            (state.epoch > 0 ||
              Date.now() - (state.slotRenewedAtMs ?? row.createdAt.getTime()) >= slotRenewalMs)
          ) {
            const slot = await acquireAgentRunSlot({
              enforce: state.epoch === 0 && state.slotMode === 'enforced',
              holderId: row.id,
              userId: row.userId,
            });
            if (!slot.acquired) throw new ConnectError('Slot unavailable', Code.ResourceExhausted);
            state.slotRenewedAtMs = Date.now();
          }
          await writeState(turn, {
            ...state,
            checkpointStoreId,
            claimId,
            ...(state.epoch === 0 && {
              claimedAtMs: Date.now(),
              workerStartedAtMs:
                request.workerStartedAtMs &&
                request.workerStartedAtMs > 0n &&
                request.workerStartedAtMs <= BigInt(Number.MAX_SAFE_INTEGER)
                  ? Number(request.workerStartedAtMs)
                  : undefined,
            }),
            epoch,
            historyOmissions:
              historyOmissions && Object.keys(historyOmissions).length
                ? historyOmissions
                : undefined,
            inputDigest,
            leaseUntilMs,
            phase: 'claimed',
            workerId,
          });
          await scheduleWatch(turn.db, row.id, turn.state);
          if (state.epoch === 0)
            firstClaim = {
              accepted: (row.startedAt ?? row.createdAt).getTime(),
              claimed: turn.state.claimedAtMs,
            };
        }
        return create(AcquireResponseSchema, {
          acceptedSeq: BigInt(state.acceptedSeq),
          agentId: row.agentId,
          assistantMessageId: state.assistantMessageId,
          epoch: input.epoch,
          historyRev: BigInt(state.historyRev),
          leaseTransfer: previousOwner(state),
          messages: input.messages,
          model: input.model,
          operationId: row.id,
          originActionId: state.agentShare ? undefined : state.originActionId,
          plan,
          provider: input.provider,
          recovery,
          systemRole,
          topicId: row.topicId,
          turnId,
          userId: row.userId,
          userMessageId: row.appContext?.sourceMessageId,
          viewerUserId: state.agentShare?.visitorUserId,
          viewScope: state.agentShare ? 'visitor' : 'owner',
          workspaceId: row.workspaceId ?? undefined,
        });
      },
    );
    if (!acquired) {
      await this.settle(turnId);
      revoked();
    }
    if (firstClaim) hostSpan('turn.accept_claim', firstClaim.accepted, firstClaim.claimed);
    return acquired;
  }

  async sync(request: SyncRequest) {
    const result = await this.locked(request.turnId, async (turn) => {
      const { row } = turn;
      let { state } = turn;
      assertEpoch(state, request.epoch, 'sync');
      if (request.workerId !== state.workerId || !state.branchId) fenced();
      if (request.historyRev !== BigInt(state.historyRev)) conflict(state, 'HISTORY_CHANGED');
      if (request.lastApplied > BigInt(state.acceptedSeq)) invalid();
      const response = create(SyncResponseSchema, {
        acceptedSeq: BigInt(state.acceptedSeq),
        historyRev: BigInt(state.historyRev),
        leaseUntilMs: BigInt(state.leaseUntilMs ?? 0),
      });
      if (await closeIfRevoked(turn)) {
        response.revoked = true;
        response.leaseUntilMs = 0n;
        return response;
      }
      if (request.transfer) await acknowledgeTransfer(turn, request.transfer);
      else if (state.leaseTransfer && !state.leaseTransfer.acknowledged) fenced();
      const plan = await hostPhase('plan.refresh', () => refreshPlan(turn, this.deployment));
      state = turn.state;
      response.acceptedSeq = BigInt(state.acceptedSeq);
      if (!plan.versions) fenced();
      if (
        !request.versions ||
        encode(VersionsSchema, request.versions) !== encode(VersionsSchema, plan.versions)
      ) {
        response.plan = plan;
        response.invalidateFrom =
          request.versions?.route !== plan.versions.route ? 'route' : 'policy';
      }
      if (request.lastApplied < BigInt(state.acceptedSeq)) {
        const head = state.control;
        if (
          head &&
          request.cachedControlRef === head.ref &&
          head.acceptedSeq === state.acceptedSeq &&
          head.epoch === state.epoch &&
          head.generation === state.generation &&
          request.cachedThrough === response.acceptedSeq
        )
          response.useCachedCommands = true;
        else response.commands = await readCommands(turn, request.lastApplied);
      }
      // The host run slot expires independently of the much longer worker
      // lease. Do not let a long provider stream disappear from concurrency.
      const now = Date.now();
      const leaseMs = ownerLifetime(state);
      const renewLease = (state.leaseUntilMs ?? 0) < now + leaseMs / 2;
      const renewSlot = usesSlot(turn) && now - (state.slotRenewedAtMs ?? 0) >= slotRenewalMs;
      if (renewSlot) await renewAgentRunSlot(row.userId, row.id);
      if (renewLease || renewSlot)
        await writeState(turn, {
          ...state,
          ...(renewLease && { leaseUntilMs: now + leaseMs }),
          ...(renewSlot && { slotRenewedAtMs: now }),
        });
      if (renewLease) {
        await scheduleWatch(turn.db, row.id, turn.state);
        response.leaseUntilMs = BigInt(now + leaseMs);
      }
      if (response.plan) {
        response.plan.leaseUntilMs = response.leaseUntilMs;
        response.plan.generation = BigInt(state.generation);
      }
      return response;
    });
    if (result.revoked) {
      releasePrefix(request);
      await this.settle(request.turnId);
    }
    return result;
  }

  async park(request: ParkRequest) {
    const { parkId, turnId, recovery, deadlineMs, epoch, seenSeq, historyRev, waitFor } = request;
    if (
      !parkId ||
      parkId.length > 512 ||
      !recovery ||
      !recovery.checkpoint.length ||
      !waitFor.length ||
      deadlineMs > BigInt(Number.MAX_SAFE_INTEGER) ||
      deadlineMs <= 0 ||
      recovery.lastApplied !== seenSeq ||
      recovery.traceSeq > BigInt(Number.MAX_SAFE_INTEGER) ||
      sha256(recovery.checkpoint) !== Buffer.from(recovery.digest).toString('hex')
    )
      invalid();
    let checkpoint;
    try {
      checkpoint = fromBinary(RecoveryDeltaSchema, recovery.checkpoint);
    } catch {
      invalid();
    }
    if (checkpoint.historyRev !== historyRev) invalid();
    const digest = sha256(toBinary(ParkRequestSchema, request));
    const parked = await controlledTurn(
      this.db,
      this.deployment,
      turnId,
      { kind: 'park', id: turnId + '/' + parkId, digest, finish: true },
      async (turn) => {
        const { row, state, db } = turn;
        const prior = await waitDigest(db, turnId, parkId);
        if (prior) {
          if (prior !== digest) reused();
          return create(ParkResponseSchema, { acceptedSeq: seenSeq, parked: true });
        }
        assertEpoch(state, epoch);
        assertRevision(state, historyRev, seenSeq);
        if (state.stopRequested || !state.branchId) fenced();
        if (await closeIfRevoked(turn)) return;
        const waiting = await db
          .select({ id: toolRequests.id })
          .from(toolRequests)
          .where(
            and(
              eq(toolRequests.ownerTurn, turnId),
              inArray(toolRequests.key, waitFor.map(actionKey)),
              inArray(toolRequests.status, ['pending', 'approved', 'claimed']),
            ),
          );
        if (waiting.length !== waitFor.length) fenced();
        await saveWait(
          turn,
          {
            deadline: new Date(Number(deadlineMs)),
            deploymentId: state.deploymentId,
            digest,
            epoch: state.epoch,
            parkId,
            parkedView: parkedView(checkpoint),
            seenSeq: state.acceptedSeq,
            turnId,
            waitFor,
          },
          recovery,
          checkpoint,
        );
        await scheduleWait(turn, parkId, new Date(Number(deadlineMs)));
        const waitStartedAtMs = Date.now();
        await freezeSettlement(
          db,
          turnId,
          'interrupted',
          Math.max(
            0,
            waitStartedAtMs -
              (row.startedAt ?? row.createdAt).getTime() -
              (state.waitDurationMs ?? 0),
          ),
          true,
        );
        await writeState(turn, {
          ...state,
          phase: 'parked',
          parkId,
          parkDeadlineMs: Number(deadlineMs),
          leaseTransfer: undefined,
          leaseTransfers: undefined,
          checkpointStoreId: undefined,
          waitStartedAtMs,
          leaseUntilMs: undefined,
          pendingCount: waiting.length,
          traceSeq: Math.max(state.traceSeq, Number(recovery.traceSeq)),
        });
        if (usesSlot(turn)) await releaseAgentRunSlot(row.userId, row.id);
        forgetPlan(turn);
        releasePrefix(request);
        return create(ParkResponseSchema, { acceptedSeq: seenSeq, parked: true });
      },
    );
    if (!parked) {
      releasePrefix(request);
      await this.settle(turnId);
      revoked();
    }
    return parked;
  }

  async dispatch(input: StreamModelRequest) {
    const reserved = await this.locked(input.turnId, (turn) => reserveAttempt(turn, input));
    if (!reserved) throw new PlanChanged();
    return reserved;
  }

  async commit(request: CommitRequest) {
    const { commitId, delta, epoch, historyRev, seenSeq, turnId } = request;
    if (!commitId || commitId.length > 256 || delta.case !== 'result') invalid();
    const result = delta.value;
    const commitDigest = sha256(toBinary(ModelResultSchema, result));
    if (commitDigest !== Buffer.from(request.digest).toString('hex')) invalid();
    let startedAtMs: number | undefined;
    const committed = await controlledTurn(
      this.db,
      this.deployment,
      turnId,
      { kind: 'commit', id: turnId + '/' + commitId, digest: commitDigest, finish: true },
      async (turn) => {
        const { row, state } = turn;
        if (state.phase === 'committed') {
          if (
            !state.branchId &&
            state.commitId === 'stop-before-dispatch' &&
            state.claimId &&
            result.attemptId === attemptIdFor(state.claimId) &&
            result.finishReason === 'interrupted' &&
            !result.outputText &&
            !result.usage &&
            !result.reasoning
          )
            return state;
          if (
            state.commitId !== commitId ||
            state.commitDigest !== commitDigest ||
            epoch !== BigInt(state.epoch) ||
            historyRev + 1n !== BigInt(state.historyRev) ||
            seenSeq !== BigInt(state.sealedSeq ?? 0)
          )
            fenced();
          return state;
        }
        const interrupted =
          state.leaseTransfer?.acknowledged === 'missing' &&
          result.finishReason === 'interrupted' &&
          !result.runs.length &&
          !result.outputText &&
          !result.reasoning &&
          !result.usage &&
          result.traceSeq <= BigInt(state.traceSeq);
        assertEpoch(state, epoch, interrupted ? 'interrupt' : 'effect');
        assertRevision(state, historyRev, seenSeq);
        if (row.status !== 'idle' || !state.claimId) fenced();
        if (!state.branchId) {
          if (result.attemptId !== attemptIdFor(state.claimId)) fenced();
          // A journaled interruption can arrive before the adapter saw an attempt.
          if (
            state.phase !== 'dispatched' &&
            !(
              state.phase === 'claimed' &&
              result.finishReason === 'interrupted' &&
              result.errorMessage &&
              !result.outputText &&
              !result.reasoning &&
              !result.usage
            )
          )
            fenced();
        } else if (result.causeId && result.causeId !== state.causeId) fenced();
        if (state.branchId && (await closeIfRevoked(turn))) return;
        startedAtMs = (row.startedAt ?? row.createdAt).getTime();
        return writeOutcome(turn, result, { commitDigest, commitId });
      },
    );
    releasePrefix(request);
    if (!committed) {
      await this.settle(turnId);
      revoked();
    }
    if (startedAtMs !== undefined) {
      hostSpan('turn.wall', startedAtMs, Date.now());
      hostSpan('turn.wait', 0, committed.waitDurationMs);
    }
    await this.settle(turnId);
    return create(CommitResponseSchema, {
      committedRevision: BigInt(committed.historyRev),
      finalEventId: committed.branchId ? finalEventId(turnId) : turnId + ':2',
      pendingCount: BigInt(committed.pendingCount),
      epoch: BigInt(committed.epoch),
    });
  }

  async settle(turnId: string) {
    // The seal freezes the amount and reason. A Cloud quota check can hold
    // the billing lock while it conditionally submits a stop to the host.
    // Never take that same lock from inside an operation transaction.
    const sealed = await readTurn(this.db, this.deployment, turnId);
    const { row, state } = sealed;
    if (!state.pending || state.phase !== 'committed') return;
    if (usesSlot(sealed)) await releaseAgentRunSlot(row.userId, row.id);
    await settleAgentRunFee({
      durationMs:
        row.processingTimeMs === null
          ? undefined
          : Math.max(0, row.processingTimeMs - (state.waitDurationMs ?? 0)),
      operationId: row.id,
      reason: state.billingReason ?? row.status,
      userId: row.userId,
    });
    // External settlement is idempotent by operation. ACK only that exact
    // seal and retain any approval or follow-up received during the call.
    await this.locked(turnId, async (current) => {
      if (!current.state.pending) return;
      if (
        current.state.phase !== 'committed' ||
        current.row.userId !== row.userId ||
        current.state.commandDigest !== state.commandDigest ||
        current.state.commitId !== state.commitId ||
        current.state.commitDigest !== state.commitDigest
      )
        fenced();
      if (current.state.branchId) await markSettled(current.db, row.id);
      await writeState(current, { ...current.state, pending: false });
    });
  }

  async expire(turnId: string, generation?: number) {
    const done = await controlledTurn(
      this.db,
      this.deployment,
      turnId,
      {
        kind: 'expire',
        id: turnId + '/' + (generation ?? 0),
        digest: sha256(JSON.stringify([turnId, generation])),
        finish: true,
      },
      async (turn) => {
        const { row, state } = turn;
        if (
          state.phase === 'committed' ||
          state.phase === 'parked' ||
          (generation && state.generation !== generation)
        )
          return true;
        if (
          (state.leaseUntilMs ??
            row.updatedAt.getTime() +
              (state.startPending || state.branchId ? sharedLeaseMs : abandonmentMs)) > Date.now()
        )
          return false;
        if (await transferExpired(turn)) return 'transferred';
        const result = create(ModelResultSchema, {
          attemptId: state.attemptId,
          errorMessage: 'Turn expired',
          finishReason: 'interrupted',
        });
        await writeOutcome(turn, result, {
          commitDigest: sha256(toBinary(ModelResultSchema, result)),
          commitId: 'expired',
        });
        return true;
      },
    );
    if (done === true) await this.settle(turnId);
    return !!done;
  }
}
