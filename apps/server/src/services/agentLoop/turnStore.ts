import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { eq } from 'drizzle-orm';

import {
  acquireAgentRunSlot,
  releaseAgentRunSlot,
  renewAgentRunSlot,
} from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { agentOperations } from '@/database/schemas';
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
  HistoryBaselineSchema,
  ModelResultSchema,
  RecoveryDeltaSchema,
  type StreamModelRequest,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { VersionsSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { hostPhase, hostSpan } from '@/server/utils/loopHostObservation';

import { limitClientCalls } from './actions';
import { loadActions } from './actionState';
import { freezeSettlement, markSettled } from './admission';
import { reserveAttempt } from './attempts';
import { scheduleWait } from './deadlines';
import { pendingEvent } from './delivery';
import { connection, records } from './execution';
import { readTool } from './execution/toolRequests';
import { releaseWait, waitDigest } from './execution/waits';
import { ensureAssistant } from './history';
import { readHistory } from './historySnapshot';
import { turnHistory } from './loadSpine';
import { releasePrefix } from './modelInput';
import { closeIfRevoked, writeOutcome } from './outcome';
import { parkedView } from './parkedView';
import { deliverOutcomeSoon } from './promptDelivery';
import { refreshPlan } from './sourceRefresh';
import { PlanChanged } from './sources';
import {
  assertEpoch,
  assertRevision,
  attemptIdFor,
  closedByHost,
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
import { todoReminder } from './todoReminder';
import {
  assertStillAuthorized,
  controlledTurn,
  readCommands,
  readTurn,
  saveOwnership,
  withLockedBranch,
  withLockedTurn,
  writeState,
} from './transaction';
import { saveWait } from './waitRecovery';
import { peek } from './work';

const slotRenewalMs = 75_000;
function usesSlot({ row, state }: LockedTurn) {
  return !row.workspaceId && !state.agentShare && state.slotMode !== 'exempt';
}

type WaitingStatus = 'waiting_for_human' | 'waiting_for_async_tool' | 'waiting_for_client';

async function parkConfirmed(
  { db, row }: LockedTurn,
  seenSeq: bigint,
  status: WaitingStatus,
  parkId: string,
) {
  const store = records(db, row.id);
  const previous = await store.get<string>('wait', 'summary:' + parkId);
  const columns = {
    totalCost: agentOperations.totalCost,
    totalTokens: agentOperations.totalTokens,
  };
  const where = eq(agentOperations.id, row.id);
  const [usage] =
    row.status === status
      ? await db.select(columns).from(agentOperations).where(where)
      : await db
          .update(agentOperations)
          .set({ status, updatedAt: new Date() })
          .where(where)
          .returning(columns);
  if (!usage) fenced();
  const summaryJson =
    previous?.data ??
    JSON.stringify({
      agentId: row.agentId,
      completionReason: status,
      model: row.model,
      operationId: row.id,
      provider: row.provider,
      startedAt: (row.startedAt ?? row.createdAt).getTime(),
      topicId: row.topicId,
      totalCost: Number(usage.totalCost ?? 0),
      totalTokens: usage.totalTokens ?? 0,
      traceId: row.id,
      userId: row.userId,
    });
  if (!previous) await store.write('wait', 'summary:' + parkId, summaryJson);
  return create(ParkResponseSchema, { acceptedSeq: seenSeq, parked: true, summaryJson });
}

async function loadRecovery(turn: LockedTurn) {
  const { state } = turn;
  const actions = await loadActions(turn);
  if (!actions.length && state.acceptedSeq === 1) return;
  const recovery = create(RecoverySchema, { causeId: state.causeId, lastApplied: 1n, nextRun: 1 });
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
        const { runtime } = turn;
        if (
          !runtime?.found ||
          !request.epoch ||
          request.epoch !== runtime.epoch ||
          request.epoch > BigInt(Number.MAX_SAFE_INTEGER) ||
          runtime.claimId !== claimId ||
          runtime.workerId !== workerId ||
          runtime.leaseUntilMs <= BigInt(Date.now()) ||
          runtime.generation !== generation ||
          generation !== BigInt(state.generation) ||
          state.startPending ||
          ![
            'running',
            'waiting_for_human',
            'waiting_for_client',
            'waiting_for_async_tool',
          ].includes(row.status) ||
          !row.topicId ||
          !row.agentId ||
          !row.model ||
          !row.provider
        )
          fenced();
        const fresh = request.epoch > BigInt(state.epoch);
        if (
          !fresh &&
          (request.epoch !== BigInt(state.epoch) ||
            state.phase !== 'claimed' ||
            state.claimId !== claimId ||
            state.workerId !== workerId)
        )
          fenced();
        if (!fresh) await assertStillAuthorized(turn);
        else if (await closeIfRevoked(turn)) return;
        const plan = state.branchId
          ? await hostPhase('plan.refresh', () => refreshPlan(turn, this.deployment))
          : undefined;
        state = turn.state;
        if (plan && plan.features.some((key) => !request.capabilities.includes(key))) {
          throw new ConnectError('UNSUPPORTED_PLAN', Code.FailedPrecondition);
        }
        const epoch = Number(request.epoch);
        const systemRole =
          plan?.materials
            .filter((item) => item.kind === 'system')
            .map((item) => item.text)
            .join('\n\n') ?? state.systemRole;
        const history = state.external
          ? undefined
          : await hostPhase('history.load', () => turnHistory(turn, plan));
        const input = create(StreamModelRequestSchema, {
          attemptId: attemptIdFor(claimId),
          epoch: BigInt(epoch),
          messages: history?.messages ?? [],
          model: plan?.route?.model ?? row.model,
          provider: plan?.route?.provider ?? row.provider,
          systemRole,
          turnId,
        });
        const inputDigest = sha256(toBinary(StreamModelRequestSchema, input));
        if (!fresh && state.inputDigest && state.inputDigest !== inputDigest) fenced();
        const leaseUntilMs = Number(runtime.leaseUntilMs);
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
          if (state.parkId) await releaseWait(turn.db, turnId);
          await saveOwnership(turn, {
            ...state,
            waitDurationMs:
              (state.waitDurationMs ?? 0) +
              (state.waitStartedAtMs ? Math.max(0, Date.now() - state.waitStartedAtMs) : 0),
            waitStartedAtMs: undefined,
            parkDeadlineMs: undefined,
            parkId: undefined,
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
            inputDigest,
            leaseUntilMs,
            phase: 'claimed',
            workerId,
          });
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
          baseline: turn.history?.digest,
          coveredIds: history?.covered,
          epoch: input.epoch,
          historyRev: BigInt(state.historyRev),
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
      // A worker that names its snapshot can replace it with the current one.
      if (request.baseline && turn.history && turn.history.digest !== request.baseline) {
        const { messages, covered } = await readHistory(turn.db, row.id, turn.history);
        response.history = toBinary(
          HistoryBaselineSchema,
          create(HistoryBaselineSchema, {
            coveredIds: covered,
            digest: turn.history.digest,
            messages,
          }),
        );
      }
      if (request.lastApplied < BigInt(state.acceptedSeq)) {
        response.commands = await readCommands(turn, request.lastApplied);
      }
      // The host run slot expires independently of the much longer worker
      // lease. Do not let a long provider stream disappear from concurrency.
      const now = Date.now();
      if (usesSlot(turn) && now - (state.slotRenewedAtMs ?? 0) >= slotRenewalMs) {
        await renewAgentRunSlot(row.userId, row.id);
        await writeState(turn, { ...state, slotRenewedAtMs: now });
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
          if (
            state.phase === 'parked' &&
            state.epoch === Number(epoch) &&
            state.parkId === parkId
          ) {
            const status = state.waitingStatus ?? 'waiting_for_human';
            const result = await parkConfirmed(turn, seenSeq, status, parkId);
            if (row.status !== status && usesSlot(turn))
              await releaseAgentRunSlot(row.userId, row.id);
            return result;
          }
          const summary = await records(db, turnId).get<string>('wait', 'summary:' + parkId);
          if (summary)
            return create(ParkResponseSchema, {
              acceptedSeq: seenSeq,
              parked: true,
              summaryJson: summary.data,
            });
          // The previous owner died between recording the intent and
          // publishing the parked state. Resume only its exact transition.
          if (state.epoch !== Number(epoch) || state.parkId) fenced();
        }
        assertEpoch(state, epoch);
        assertRevision(state, historyRev, seenSeq);
        if (state.stopRequested || !state.branchId) fenced();
        if (await closeIfRevoked(turn)) return;
        const waiting = await Promise.all(waitFor.map((id) => readTool(db, turnId, id)));
        if (
          new Set(waitFor).size !== waitFor.length ||
          waiting.some(
            (t) =>
              !t ||
              t.ownerTurn !== turnId ||
              !['pending', 'approved', 'claimed'].includes(t.status),
          )
        )
          fenced();
        const waitingStatus = waiting.some((t) => t?.status === 'pending')
          ? 'waiting_for_human'
          : waiting.some((t) => t?.executor === 'browser')
            ? 'waiting_for_client'
            : 'waiting_for_async_tool';
        await limitClientCalls(
          turn,
          waiting.flatMap((t) => t ?? []),
        );
        if (!prior)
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
          waitingStatus,
          parkId,
          parkDeadlineMs: Number(deadlineMs),
          waitStartedAtMs,
          leaseUntilMs: undefined,
          pendingCount: waiting.length,
          traceSeq: Math.max(state.traceSeq, Number(recovery.traceSeq)),
        });
        const confirmed = await parkConfirmed(turn, seenSeq, waitingStatus, parkId);
        if (usesSlot(turn)) await releaseAgentRunSlot(row.userId, row.id);
        releasePrefix(request);
        return confirmed;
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
    const reserved = await this.locked(input.turnId, async (turn) => {
      const attempt = await reserveAttempt(turn, input);
      // Let a page opened during this request find the answer it will fill.
      const n = input.iterationNo;
      if (attempt?.plan && n > 1 && n === (turn.state.completedIteration ?? 0) + 1)
        await ensureAssistant(turn, n);
      if (!attempt?.plan || input.purpose) return attempt;
      return { ...attempt, reminder: await todoReminder(turn, input, attempt.plan) };
    });
    if (!reserved) throw new PlanChanged();
    return reserved;
  }

  /** A look at the turn without holding it. */
  read(turnId: string) {
    return readTurn(this.db, this.deployment, turnId);
  }

  /** Change the stored conversation of a running step. Lock the conversation
   * before the operation, in the order every other writer of both uses. */
  async rewrite<T>(
    input: Pick<StreamModelRequest, 'epoch' | 'turnId'>,
    callback: (turn: LockedTurn) => Promise<T>,
  ) {
    return withLockedBranch(this.db, this.deployment, input.turnId, async (turn) => {
      assertEpoch(turn.state, input.epoch);
      if (turn.row.status !== 'running' || turn.state.stopRequested) fenced();
      await assertStillAuthorized(turn);
      return callback(turn);
    });
  }

  /** Put a compacted conversation in place of the one this turn runs on. The
   * worker picks it up with its next Sync, a successor with its Acquire. */
  async replaceHistory(turn: LockedTurn, history: Parameters<typeof refreshPlan>[4]) {
    await refreshPlan(turn, this.deployment, undefined, undefined, history);
    await writeState(turn, { ...turn.state, inputDigest: undefined });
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
        assertEpoch(state, epoch);
        assertRevision(state, historyRev, seenSeq);
        if (row.status !== 'running' || !state.claimId) fenced();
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
    // The outcome is durable and its settlement is queued. Billing trouble
    // must not make the worker treat a confirmed Commit as failed.
    await this.settle(turnId).catch(() =>
      console.warn('[AgentLoop] Settlement deferred', { turnId }),
    );
    if (committed) deliverOutcomeSoon(this.db, this.deployment, turnId, committed);
    if (!committed) revoked();
    if (startedAtMs !== undefined) {
      hostSpan('turn.wall', startedAtMs, Date.now());
      hostSpan('turn.wait', 0, committed.waitDurationMs);
    }
    return create(CommitResponseSchema, {
      committedRevision: BigInt(committed.historyRev),
      summaryJson: committed.summaryJson,
      finalEventId: committed.branchId ? finalEventId(turnId) : turnId + ':2',
      pendingCount: BigInt(committed.pendingCount),
      epoch: BigInt(committed.epoch),
    });
  }

  /** The worker retires only turns it committed. Remove what it still holds for
   * a turn the host closed, once every effect of that end has been delivered:
   * retirement drops the deliveries that remain. */
  async retireClosed(turnId: string) {
    const { state } = await readTurn(this.db, this.deployment, turnId);
    if (!closedByHost(state)) return;
    const { dispatch, execution } = connection(this.db);
    for (const kind of ['settle', 'hook', 'child-complete', 'cancel-children', 'final'] as const) {
      const { eventId } = pendingEvent(turnId, state, kind);
      if (await peek(this.db, kind === 'settle' ? 'settlement' : 'delivery', turnId, eventId))
        throw new ConnectError('Turn effects are pending', Code.Unavailable);
    }
    const runtime = await dispatch.inspect({ turnId });
    // Another worker may still pick the turn up, learn that it is settled and
    // retire it normally.
    if (runtime.found && ['notifying', 'done'].includes(runtime.phase)) return;
    if (runtime.found && runtime.phase !== 'rejected')
      throw new ConnectError('Turn is still owned', Code.Unavailable);
    // Never reuse the deletion override. The execution service checks
    // the phase, epoch and concurrent source cleanup atomically.
    await execution.retire({ turnId, throughEpoch: runtime.epoch, abandoned: true });
  }

  async settle(turnId: string) {
    // The seal freezes the amount and reason. A Cloud quota check can hold
    // the billing lock while it conditionally submits a stop to the host.
    // Never take that same lock from inside an operation transaction.
    const sealed = await this.locked(turnId, async (turn) => turn);
    const { row, state } = sealed;
    const missing = state.commitId === 'execution-missing';
    if ((!state.pending && !missing) || state.phase !== 'committed') return;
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
      if (!current.state.pending && !missing) return;
      if (
        current.state.phase !== 'committed' ||
        current.row.userId !== row.userId ||
        current.state.commandDigest !== state.commandDigest ||
        current.state.commitId !== state.commitId ||
        current.state.commitDigest !== state.commitDigest
      )
        fenced();
      if (current.state.branchId) await markSettled(current.db, row.id);
      if (missing) return;
      await writeState(current, { ...current.state, pending: false });
    });
  }
}
