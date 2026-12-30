import type { AgentState } from '@lobechat/agent-runtime';
import { getLlmCallCount, isParkedStatus } from '@lobechat/agent-runtime';
import { ABANDONED_OPERATION_ERROR_PREFIX } from '@lobechat/const/goal';
import type { FollowUpBehavior } from '@lobechat/types';
import debug from 'debug';

import type { AgentAbandonmentMark } from '@/database/models/agentOperation';
import {
  createFollowUpModeResolver,
  headEntryFollowUpMode,
} from '@/server/services/aiAgent/steerQueue/entryFollowUpMode';
import { isTurn } from '@/server/services/goAgentRuntime/turn/identity';
import { turnStatus } from '@/server/services/goAgentRuntime/turn/status';
import { redisService } from '@/server/services/redis';
import { createHeartbeatWatch } from '@/server/utils/agentLoopObservation';
import { getInvocationDeadline } from '@/server/utils/invocationDeadline';

import { hookDispatcher } from '../hooks';
import {
  controlDeferredToolResult,
  type DeferredToolResultControlInput,
  loadDurableToolResultHooks,
} from '../hooks/deferredToolResultControl';
import { OPERATION_LEASE_STALE_MS } from '../operationLease';
import { endRunMeter } from '../runMeterReport';
import { readVisitorRunOwner } from '../runOwner';
import { settleRunResources } from '../settleRunResources';
import { steerQueueScopeOf, subAgentSteerQueueScopeOf } from '../steerQueueScope';
import {
  type AgentStepContinuation,
  type DeferredMessagePatch,
  type OperationStatusResult,
  type StartExecutionParams,
  type StartExecutionResult,
} from '../types';
import {
  DEAD_OPERATION_LEASE_MS,
  DURABLE_LEASE_HEARTBEAT_EVERY_TICKS,
  STEP_LOCK_HEARTBEAT_MS,
  STEP_LOCK_TTL_SECONDS,
} from './constants';
import { publishDeferredMessagePatch } from './executeStep/messagePatch';
import type { AgentRuntimeServiceContext } from './types';

const log = debug('lobe-server:agent-runtime-service');

/** What this module reads off the service. */
export type OperationControlDeps = Pick<
  AgentRuntimeServiceContext,
  | 'agentOperationModel'
  | 'baseURL'
  | 'completionLifecycle'
  | 'coordinator'
  | 'delegate'
  | 'endExpiredClientLlmWait'
  | 'messageModel'
  | 'queryUiMessages'
  | 'queueService'
  | 'serverDB'
  | 'streamManager'
  | 'traceRecorder'
  | 'userId'
  | 'workspaceId'
>;

/** Why a heartbeat stopped vouching for a step that has not ended. */
type LivenessReleaseReason = 'invocation-deadline' | 'lease-unconfirmed';

/**
 * Keep a running step's two liveness records fresh: the step lock in Redis,
 * which keeps a redelivery from running the step twice, and the durable lease
 * on the row, which keeps `StaleOperationReaper` from redriving it.
 *
 * The timer only proves that the process is alive, not that the step moves: a
 * step awaiting something that never settles (a query on a connection that
 * died silently) would be vouched for until the process exits, and nothing
 * else could take the run over. So the heartbeat gives up, for good, when
 *
 * - the invocation deadline passed. No host kills an invocation at it, and no
 *   step may outlast it: the LLM call is stopped a minute before.
 * - the lease was not refreshed for the whole stale window. The reaper then
 *   treats the step as dead, and every redrive would bounce off a lock this
 *   heartbeat kept alive until the redrive budget is spent.
 *
 * For the same reason the lease is only refreshed on a lock that was: a worker
 * that lost the lock may not commit, so it must not hide the run either.
 *
 * Giving up does not stop the step. If it does settle later it can commit only
 * while nobody else took the lock (see `assertStepOwnership`).
 */
export function startStepLockHeartbeat(
  deps: OperationControlDeps,
  operationId: string,
  stepIndex: number,
  ownerId: string,
): () => void {
  const deadlineAt = getInvocationDeadline();
  let beatsSinceLease = 0;
  let leaseConfirmedAt = Date.now();
  let stopped = false;
  const watch = createHeartbeatWatch({
    intervalMs: STEP_LOCK_HEARTBEAT_MS,
    lockTtlMs: STEP_LOCK_TTL_SECONDS * 1000,
    operationId,
    stepIndex,
  });

  const stop = () => {
    stopped = true;
    clearInterval(timer);
  };

  const releaseReason = (now: number): LivenessReleaseReason | undefined => {
    if (deadlineAt !== undefined && now >= deadlineAt) return 'invocation-deadline';
    if (now - leaseConfirmedAt >= OPERATION_LEASE_STALE_MS) return 'lease-unconfirmed';
  };

  const beat = async () => {
    beatsSinceLease += 1;
    const lockRefreshed = await deps.coordinator.refreshStepLock(
      operationId,
      stepIndex,
      STEP_LOCK_TTL_SECONDS,
      ownerId,
    );
    watch.refreshed(lockRefreshed);
    if (!lockRefreshed) {
      log(
        '[%s][%d] Step lock heartbeat did not refresh; ownership may have changed',
        operationId,
        stepIndex,
      );
      return;
    }
    if (stopped || beatsSinceLease < DURABLE_LEASE_HEARTBEAT_EVERY_TICKS) return;

    const touchedAt = Date.now();
    const leaseRefreshed = await deps.agentOperationModel.touchRunning(operationId);
    // `false` is an answer too: the row left `running`, so there is no lease to keep.
    beatsSinceLease = 0;
    leaseConfirmedAt = Math.max(leaseConfirmedAt, touchedAt);
    if (!leaseRefreshed) {
      log(
        '[%s][%d] Durable operation lease was lost; terminal persistence will be rejected',
        operationId,
        stepIndex,
      );
    }
  };

  const timer = setInterval(() => {
    watch.beat();

    const reason = releaseReason(Date.now());
    if (reason) {
      stop();
      console.warn(
        JSON.stringify({
          event: 'agent.step_liveness_released',
          operationId,
          reason,
          stepIndex,
          ...watch.inFlight(),
        }),
      );
      return;
    }

    beat().catch((error) => {
      log('[%s][%d] Step lock heartbeat failed: %O', operationId, stepIndex, error);
    });
  }, STEP_LOCK_HEARTBEAT_MS);

  const timerWithUnref = timer as { unref?: () => void };
  timerWithUnref.unref?.();

  return stop;
}

/**
 * Whether someone already asked this run to stop (the interrupt sentinel is
 * set), even though it may still be finishing its current step.
 */
export async function isOperationInterrupted(
  deps: OperationControlDeps,
  operationId: string,
): Promise<boolean> {
  // A turn of the Go engine shows it once the stop took effect.
  if (isTurn(operationId))
    return (await deps.agentOperationModel.findById(operationId))?.status === 'interrupted';
  return deps.coordinator.isInterrupted(operationId);
}

/**
 * Interrupt a running agent operation by setting its state to 'interrupted'.
 * The agent will stop at the next step boundary (cannot abort an in-flight LLM call).
 * Works with both Redis and InMemory state managers via the coordinator abstraction.
 *
 * @returns true if interruption is acknowledged (including an already terminal operation),
 * false if missing runtime state prevents confirming that the operation has stopped.
 */
export async function interruptOperation(
  deps: OperationControlDeps,
  operationId: string,
  options?: {
    /**
     * Leave a parked run's row open. The caller reports the ending itself and
     * then calls {@link settleInterruptedPark}, so the run's own `interrupted`
     * completion cannot reach the parent before that report.
     */
    deferParkSettle?: boolean;
  },
): Promise<boolean> {
  const state = await deps.coordinator.loadAgentState(operationId);
  if (!state) {
    // Runtime state can expire before the task-topic completion callback lands.
    // Absence alone is not proof of exit (e.g. another in-memory worker owns
    // the run). Only an owned, durably terminal operation can acknowledge it.
    const operation = await deps.agentOperationModel.findById(operationId);
    if (!operation) return false;
    if (['done', 'error', 'interrupted', 'abandoned'].includes(operation.status)) return true;

    // A `running` row with no runtime state whose durable lease stopped
    // refreshing long ago has nothing executing it: the step heartbeat moves
    // `updatedAt` every few minutes while a step is live. Without this, the
    // row stays `running` forever and every stop request on its task is
    // refused as unconfirmed. Retire it atomically — a concurrent heartbeat
    // moves `updatedAt` past the cutoff and wins, keeping a live run alive.
    if (
      operation.status === 'running' &&
      operation.updatedAt &&
      new Date(operation.updatedAt).getTime() < Date.now() - DEAD_OPERATION_LEASE_MS
    ) {
      const retired = await deps.agentOperationModel.settleStaleRunning(
        operationId,
        new Date(Date.now() - DEAD_OPERATION_LEASE_MS),
      );
      if (retired) {
        const owner = readVisitorRunOwner(operation.metadata);
        if (owner) await settleRunResources(owner, operationId, 'abandoned');
        await endRunMeter({
          lost: true,
          operationId,
          reason: 'abandoned',
          userId: operation.userId,
        });
      }
      return retired;
    }
    return false;
  }

  if (state.status === 'done' || state.status === 'error' || state.status === 'interrupted') {
    // A retried stop must be able to settle a stale running task-topic without
    // overwriting the original completion outcome or emitting another stop.
    return true;
  }

  // Sentinel FIRST: the poller and the step-boundary check read only the
  // sentinel, so it must become visible no later than the interrupted
  // state — otherwise a boundary check landing between the two writes
  // reads false and the following saveStepResult clobbers the
  // interruption. Writing it first also keeps failure atomic: if the
  // sentinel write throws, the state below is never marked either, so the
  // two never diverge. A sentinel that lands without the state save
  // (crash between the writes) only stops the op earlier than the record
  // shows — the step-boundary check then persists the interrupted state.
  await deps.coordinator.markInterrupted(operationId);

  const parkedWait = state.status === 'waiting_for_client' ? state.clientLlmWait : undefined;
  const interruptedState: AgentState = {
    ...state,
    ...(state.status === 'waiting_for_client' && { clientLlmWait: undefined }),
    lastModified: new Date().toISOString(),
    status: 'interrupted',
  };
  await deps.coordinator.saveAgentState(operationId, interruptedState);

  if (state.status === 'waiting_for_async_tool' && !options?.deferParkSettle) {
    await settleInterruptedPark(deps, operationId, interruptedState);
  }

  // A run parked for a client has no step that would reach a boundary and
  // settle it, so settle it here — otherwise the row and the topic stay live
  // until the wait expires. Its waiting card goes too: nothing can continue it.
  if (state.status === 'waiting_for_client') {
    if (parkedWait?.assistantMessageId) {
      await deps.messageModel
        .update(parkedWait.assistantMessageId, { error: null })
        .catch((error) => log('[%s] Failed to clear the waiting notice: %O', operationId, error));
    }
    if (await deps.agentOperationModel.settleClientWait(operationId, 'interrupted')) {
      await deps.completionLifecycle.dispatchHooks(operationId, interruptedState, 'interrupted');
    } else if (parkedWait) {
      // The wait's expiry claimed the row first and has not finished (its
      // Redis state still read this park). Its retry would find the state
      // this Stop just wrote and give up, so finish it here as the row says.
      const row = await deps.agentOperationModel.findById(operationId).catch(() => undefined);
      if (row?.status === 'error') {
        log('[%s] Stop lost to the wait expiry; finishing the expiry', operationId);
        await deps.endExpiredClientLlmWait(operationId, state, parkedWait);
      }
    }
  }

  log('[%s] Operation interrupted', operationId);
  return true;
}

/**
 * End a stopped run that was parked on an async tool. No step is running that
 * would reach a boundary and settle it, and a late tool result no longer
 * resumes a stopped run. Left alone, the row stayed `waiting_for_async_tool`
 * forever, so its thread refused every follow-up as "still finishing".
 *
 * A tool result that won the resume first moved the row to `running`: its step
 * is scheduled, sees the interrupt mark and settles the run itself, so this
 * does nothing then.
 */
export async function settleInterruptedPark(
  deps: Pick<OperationControlDeps, 'agentOperationModel' | 'completionLifecycle'>,
  operationId: string,
  state: AgentState,
): Promise<void> {
  if (!(await deps.agentOperationModel.settleAsyncToolWait(operationId))) return;

  await deps.completionLifecycle.dispatchHooks(
    operationId,
    { ...state, status: 'interrupted' },
    'interrupted',
    { meterLost: true },
  );
}

/**
 * Whether the client that started this operation declared it renders `file`
 * Works. An unknown or expired operation reads as `false`, so a continuation
 * then keeps the pushed snapshot every client can render.
 */
export async function acceptsFileWorks(
  deps: OperationControlDeps,
  operationId: string,
): Promise<boolean> {
  try {
    const state = await deps.coordinator.loadAgentState(operationId);
    return state?.host?.acceptsFileWorks === true;
  } catch (error) {
    log('[%s] Failed to read the file Works declaration: %O', operationId, error);
    return false;
  }
}

export async function acceptsArtboardWorks(
  deps: OperationControlDeps,
  operationId: string,
): Promise<boolean> {
  try {
    const state = await deps.coordinator.loadAgentState(operationId);
    return state?.host?.acceptsArtboardWorks === true;
  } catch (error) {
    log('[%s] Failed to read the artboard Works declaration: %O', operationId, error);
    return false;
  }
}

export async function acceptsImageToolErrorCard(
  deps: OperationControlDeps,
  operationId: string,
): Promise<boolean> {
  const metadata = await deps.coordinator.getOperationMetadata(operationId).catch(() => null);
  return metadata?.acceptsImageToolErrorCard === true;
}

/**
 * Whether the client that started this operation declared it handles
 * `member_runtime_end`. An unknown or expired operation reads as `false`, so
 * a continuation then keeps the verbatim terminal every client understands.
 */
export async function acceptsMemberRuntimeEnd(
  deps: OperationControlDeps,
  operationId: string,
): Promise<boolean> {
  const metadata = await deps.coordinator.getOperationMetadata(operationId).catch(() => null);
  return metadata?.acceptsMemberRuntimeEnd === true;
}

/**
 * The Group Agent Builder target frozen on the durable operation row.
 *
 * An intervention continuation rebuilds its app context from server-side
 * evidence (never client input), and `state.origin` expires with the runtime
 * snapshot. The row is the only durable copy — older topics may lack
 * `topics.metadata.editingGroupId`, so without it the resumed member tools
 * answer `NoGroupContext`.
 */
export async function getOperationEditingGroupId(
  deps: OperationControlDeps,
  operationId: string,
): Promise<string | undefined> {
  try {
    const row = await deps.agentOperationModel.findById(operationId);
    const value = row?.appContext?.editingGroupId;
    return typeof value === 'string' && value ? value : undefined;
  } catch (error) {
    log('[%s] Failed to read the editing group target: %O', operationId, error);
    return undefined;
  }
}

/**
 * Record whether the client still holds user messages queued behind a run.
 * Only the run's owner may flag it; an unknown or foreign operation is a
 * no-op, so a caller cannot touch another user's run by guessing its id.
 *
 * @returns true when the flag was written
 */
export async function setQueuedMessages(
  deps: OperationControlDeps,
  operationId: string,
  pending: boolean,
  /** The Follow-up behavior of the first queued message; omitted by older clients. */
  followUpMode?: FollowUpBehavior,
): Promise<boolean> {
  const metadata = await deps.coordinator.getOperationMetadata(operationId);
  if (!metadata || metadata.userId !== deps.userId) return false;

  await deps.coordinator.setQueuedMessages(operationId, pending, followUpMode);
  log('[%s] Queued messages flag set to %s', operationId, pending);
  return true;
}

/**
 * Whether follow-ups wait behind this run: the client's flag, or the
 * follow-ups queued server-side on the run's conversation (a top-level run
 * only — see `steerQueueScopeOf`). A failed read keeps the run going: the
 * follow-up still starts once the run ends, exactly as it did before the flag
 * existed, instead of failing the step.
 */
export async function readQueuedMessagesFlag(
  deps: OperationControlDeps,
  operationId: string,
  stepIndex: number,
  state?: AgentState,
): Promise<boolean> {
  try {
    // What the first waiting follow-up was sent with decides: one in Queue
    // mode lets the run finish, and starts once it ends. The client names the
    // behavior of what it holds; the server queue, of each entry it keeps.
    const resolveMode = createFollowUpModeResolver(deps.serverDB, deps.userId);
    if (await deps.coordinator.hasQueuedMessages(operationId)) {
      const mode = (await deps.coordinator.getQueuedMessagesMode(operationId)) ?? 'setting';
      if ((await resolveMode(mode)) === 'steer') return true;
    }
    const scope = state && steerQueueScopeOf(state, deps.userId);
    if (!scope || (await redisService.steerQueue.length(scope, operationId)) === 0) return false;

    return (
      (await resolveMode((await headEntryFollowUpMode(scope, operationId)) ?? 'setting')) ===
      'steer'
    );
  } catch (error) {
    log('[%s][%d] Queued messages flag read failed: %O', operationId, stepIndex, error);
    return false;
  }
}

const SEAL_ATTEMPTS = 3;
const SEAL_RETRY_DELAY_MS = 200;

/**
 * Seal the run before its last queue read, retrying a transient Redis error:
 * an unsealed last read lets a steer appended after it wait behind a run that
 * will not read again. Redis down for every attempt also fails the parent's
 * append, so the run then ends without the seal rather than hanging on it.
 */
const sealForLastRead = async (operationId: string, stepIndex: number) => {
  for (let attempt = 1; attempt <= SEAL_ATTEMPTS; attempt++) {
    try {
      await redisService.steerQueue.seal(operationId);
      return;
    } catch (error) {
      log(
        '[%s][%d] Sealing the steer queue failed (%d): %O',
        operationId,
        stepIndex,
        attempt,
        error,
      );
      if (attempt < SEAL_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, SEAL_RETRY_DELAY_MS * attempt));
      }
    }
  }
};

/**
 * Join the follow-ups queued behind this run into it, right before its next
 * LLM call, instead of ending the run and starting another for them. Hands off
 * to the owning layer (merge, access check, persisting the user message); the
 * caller re-enters the LLM on top of that message.
 *
 * Best-effort: any failure leaves the follow-ups queued, and the run hands its
 * turn back for them at this decision point as it did before.
 *
 * @returns the user message the follow-ups became, or `undefined` when none
 * were taken in
 */
export async function injectQueuedFollowUp(
  deps: OperationControlDeps,
  operationId: string,
  stepIndex: number,
  state: AgentState,
  options?: { lastRead?: boolean },
): Promise<{ messageId: string } | undefined> {
  // A sub-agent has no composer of its own; its queue holds the steer
  // instructions its parent sent while it was running.
  const topLevelScope = steerQueueScopeOf(state, deps.userId);
  const scope = topLevelScope ?? subAgentSteerQueueScopeOf(state, deps.userId);
  if (!scope || !deps.delegate.injectQueuedFollowUp) return;

  // A sub-agent ending after this read has no hand-back to catch a steer its
  // parent appends meanwhile. Sealed before the read, the run makes that
  // parent take the steer back (`queueSubAgentSteer`) instead of leaving it
  // queued behind a run that will not read again.
  const sealing = !!options?.lastRead && !topLevelScope;
  if (sealing) await sealForLastRead(operationId, stepIndex);

  try {
    if ((await redisService.steerQueue.length(scope, operationId)) === 0) return;
    // A person's follow-up sent in Queue mode waits for the run to end, and so
    // does what follows it; a parent's steer of its sub-agent always joins.
    if (topLevelScope) {
      const head = (await headEntryFollowUpMode(topLevelScope, operationId)) ?? 'setting';
      const resolveMode = createFollowUpModeResolver(deps.serverDB, deps.userId);
      if ((await resolveMode(head)) === 'queue') return;
    }

    const injected = await deps.delegate.injectQueuedFollowUp({ operationId, scope, state });
    // It answers again with the steer in context, so it reads its queue again.
    // A seal left in place only makes the parent wait for the result instead.
    if (injected && sealing) {
      await redisService.steerQueue
        .unseal(operationId)
        .catch((error) =>
          log('[%s][%d] Unsealing the steer queue failed: %O', operationId, stepIndex, error),
        );
    }
    if (injected) {
      log(
        '[%s][%d] Joined queued follow-ups into the run as %s',
        operationId,
        stepIndex,
        injected.messageId,
      );
    }
    return injected;
  } catch (error) {
    log('[%s][%d] Joining queued follow-ups failed: %O', operationId, stepIndex, error);
    return;
  }
}

/** Review out-of-band results before any subsequent history read can expose them. */
export async function controlCompletedToolResult(
  deps: OperationControlDeps,
  input: DeferredToolResultControlInput,
) {
  const controlled = await controlDeferredToolResult(
    {
      dispatcher: hookDispatcher,
      loadState: (operationId) => deps.coordinator.loadAgentState(operationId),
      loadDurableHooks: (operationId) =>
        loadDurableToolResultHooks(deps.agentOperationModel, operationId),
      messageModel: deps.messageModel,
      userId: deps.userId,
      workspaceId: deps.workspaceId,
    },
    input,
  );
  return controlled;
}

/**
 * Publish a continuation that `executeStep` handed back instead of queueing.
 * The inline step loop calls this when it runs out of invocation budget, so
 * the remaining steps resume in a fresh invocation.
 */
export async function scheduleContinuation(
  deps: OperationControlDeps,
  continuation: AgentStepContinuation,
  /** The handing-back step's patch; published first, since no entry read here will. */
  deferredMessagePatch?: DeferredMessagePatch,
): Promise<void> {
  if (!deps.queueService) {
    throw new Error(
      `Cannot schedule continuation for ${continuation.operationId}: no queue service`,
    );
  }

  if (deferredMessagePatch) {
    await publishDeferredMessagePatch(deps, continuation.operationId, deferredMessagePatch);
  }

  // The steps this invocation inlined are still only in memory — the
  // invocation that picks the run up reads the partial from the store, and
  // the gateway pushes it issued have nothing else to carry them.
  await deps.traceRecorder.flushPartial();
  await deps.streamManager.drainPushes?.(continuation.operationId);

  await deps.queueService.scheduleMessage({
    ...continuation,
    endpoint: `${deps.baseURL}/run`,
  });

  log('[%s] Handed step %d back to the queue', continuation.operationId, continuation.stepIndex);
}

/**
 * Release a lock that was retained across an inline step loop. Owner-scoped,
 * so it is a no-op when this invocation never held the lock.
 */
export async function releaseOperationLock(
  deps: OperationControlDeps,
  operationId: string,
  stepLockOwner: string,
): Promise<void> {
  await deps.coordinator.releaseStepLock(operationId, 0, stepLockOwner);
}

type OperationRow = NonNullable<
  Awaited<ReturnType<OperationControlDeps['agentOperationModel']['findById']>>
>;

/**
 * Why the platform gave this run up, `undefined` when it did not.
 *
 * A reclaimed lease leaves the row `abandoned`. The inactivity watchdog claims
 * it as `error` instead and marks the claim (`claimForAbandonment`).
 */
const givenUpError = (row: OperationRow): string | undefined => {
  const mark = (row.metadata as { abandonment?: AgentAbandonmentMark } | null)?.abandonment;
  if (row.status !== 'abandoned' && !(row.status === 'error' && mark)) return undefined;

  return (
    row.error?.message ??
    `${ABANDONED_OPERATION_ERROR_PREFIX} ${mark?.reason ?? row.completionReason ?? 'lease_expired'}`
  );
};

/**
 * Status of a run whose runtime state is gone, for the endings only the durable
 * row can tell:
 *
 * - Parked on a human answer. Runtime state lives in Redis for two hours, but a
 *   question can stay unanswered for up to a day (`PARKED_INTERVENTION_TTL_MS`)
 *   while the row stays `waiting_for_human`. Answering `null` made a client that
 *   missed the park's terminal frame keep waiting for a stream that never comes
 *   (lobehub#23933).
 * - Given up by the platform, which deletes the runtime state right away. With
 *   `null`, a caller that waits for the run never learned that it failed.
 *
 * Any other durable status keeps the `null` answer: clients take it for an
 * outcome they cannot confirm, and do not send a queued follow-up on it.
 */
async function statusFromDurableRow(
  deps: OperationControlDeps,
  operationId: string,
): Promise<OperationStatusResult | null> {
  const row = await deps.agentOperationModel.findById(operationId);
  if (!row) return null;

  const isParked = row.status === 'waiting_for_human';
  const error = givenUpError(row);
  if (!isParked && !error) return null;

  return {
    currentState: {
      ...(error && { error }),
      lastModified: new Date(row.updatedAt).toISOString(),
      status: row.status,
      stepCount: row.stepCount ?? 0,
    },
    hasError: !!error,
    isActive: isParked,
    isCompleted: false,
    metadata: null,
    needsHumanInput: isParked,
    operationId,
    stats: {
      lastActiveTime: Date.now() - new Date(row.updatedAt).getTime(),
      totalCost: Number(row.totalCost ?? 0),
      totalMessages: 0,
      totalSteps: row.stepCount ?? 0,
      uptime: Date.now() - new Date(row.createdAt).getTime(),
    },
  };
}

/**
 * Get operation status
 */
export async function getOperationStatus(
  deps: OperationControlDeps,
  params: {
    historyLimit?: number;
    includeHistory?: boolean;
    operationId: string;
  },
): Promise<OperationStatusResult | null> {
  const { operationId, includeHistory = false, historyLimit = 10 } = params;

  try {
    log('Getting operation status for %s', operationId);
    if (isTurn(operationId))
      return await turnStatus(
        deps.serverDB,
        { userId: deps.userId, workspaceId: deps.workspaceId },
        operationId,
      );

    // Get current state and metadata
    const [currentState, operationMetadata] = await Promise.all([
      deps.coordinator.loadAgentState(operationId),
      deps.coordinator.getOperationMetadata(operationId),
    ]);

    // Operation may have expired or does not exist, return null
    if (!currentState || !operationMetadata) {
      log('Operation %s not found (may have expired)', operationId);
      return statusFromDurableRow(deps, operationId);
    }

    // Get execution history (if needed)
    let executionHistory;
    if (includeHistory) {
      try {
        executionHistory = await deps.coordinator.getExecutionHistory(operationId, historyLimit);
      } catch (error) {
        log('Failed to load execution history: %O', error);
        executionHistory = [];
      }
    }

    // Get recent stream events (for debugging)
    let recentEvents;
    if (includeHistory) {
      try {
        recentEvents = await deps.streamManager.getStreamHistory(operationId, 20);
      } catch (error) {
        log('Failed to load recent events: %O', error);
        recentEvents = [];
      }
    }

    // Calculate operation statistics
    const stats = {
      lastActiveTime: operationMetadata.lastActiveAt
        ? Date.now() - new Date(operationMetadata.lastActiveAt).getTime()
        : 0,
      totalCost: currentState.cost?.total || 0,
      totalMessages: currentState.messages?.length || 0,
      totalSteps: getLlmCallCount(currentState),
      uptime: operationMetadata.createdAt
        ? Date.now() - new Date(operationMetadata.createdAt).getTime()
        : 0,
    };

    return {
      currentState: {
        cost: currentState.cost,
        costLimit: currentState.costLimit,
        error: currentState.error,
        interruption: currentState.interruption,
        lastModified: currentState.lastModified,
        maxSteps: currentState.maxSteps,
        pendingHumanPrompt: currentState.pendingHumanPrompt,
        pendingHumanSelect: currentState.pendingHumanSelect,
        pendingToolsCalling: currentState.pendingToolsCalling,
        status: currentState.status,
        stepCount: currentState.stepCount,
        usage: currentState.usage,
      },
      executionHistory: executionHistory?.slice(0, historyLimit),
      hasError: currentState.status === 'error',
      isActive: currentState.status === 'running' || isParkedStatus(currentState.status),
      isCompleted: currentState.status === 'done',
      metadata: operationMetadata,
      needsHumanInput: currentState.status === 'waiting_for_human',
      operationId,
      recentEvents: recentEvents?.slice(0, 10),
      stats,
    };
  } catch (error) {
    log('Failed to get operation status for %s: %O', operationId, error);
    throw error;
  }
}

/**
 * Explicitly start operation execution
 */
export async function startExecution(
  deps: OperationControlDeps,
  params: StartExecutionParams,
): Promise<StartExecutionResult> {
  const { operationId, context, priority = 'normal', delay = 50 } = params;

  try {
    log('Starting execution for operation %s', operationId);

    // Check if operation exists
    const operationMetadata = await deps.coordinator.getOperationMetadata(operationId);
    if (!operationMetadata) {
      throw new Error(`Operation ${operationId} not found`);
    }

    // Get current state
    const currentState = await deps.coordinator.loadAgentState(operationId);
    if (!currentState) {
      throw new Error(`Agent state not found for operation ${operationId}`);
    }

    // Check operation status
    if (currentState.status === 'running') {
      throw new Error(`Operation ${operationId} is already running`);
    }

    if (currentState.status === 'done') {
      throw new Error(`Operation ${operationId} is already completed`);
    }

    if (currentState.status === 'error') {
      throw new Error(`Operation ${operationId} is in error state`);
    }

    if (currentState.status === 'interrupted') {
      throw new Error(`Operation ${operationId} is interrupted`);
    }

    // Build execution context
    let executionContext = context;
    if (!executionContext) {
      // If no context provided, build default context from metadata
      // Note: AgentRuntimeContext requires sessionId for compatibility with @lobechat/agent-runtime
      executionContext = {
        payload: {
          isFirstMessage: true,
          message: [{ content: '' }],
        },
        phase: 'user_input' as const,
        session: {
          messageCount: currentState.messages?.length || 0,
          sessionId: operationId,
          status: 'idle' as const,
          stepCount: currentState.stepCount || 0,
        },
      };
    }

    // Update operation status to running
    await deps.coordinator.saveAgentState(operationId, {
      ...currentState,
      lastModified: new Date().toISOString(),
      status: 'running',
    });

    // Schedule execution (if queue service is available)
    let messageId: string | undefined;
    if (deps.queueService) {
      messageId = await deps.queueService.scheduleMessage({
        context: executionContext,
        delay,
        endpoint: `${deps.baseURL}/run`,
        operationId,
        priority,
        stepIndex: currentState.stepCount || 0,
      });
      log('Scheduled execution for operation %s (messageId: %s)', operationId, messageId);
    } else {
      log('Queue service disabled, skipping schedule for operation %s', operationId);
    }

    return {
      messageId,
      operationId,
      scheduled: !!messageId,
      success: true,
    };
  } catch (error) {
    log('Failed to start execution for operation %s: %O', operationId, error);
    throw error;
  }
}
