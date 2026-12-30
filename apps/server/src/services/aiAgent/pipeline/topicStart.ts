import { isGoOperation } from '@lobechat/const/operationId';
import type { ExecAgentResult } from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import debug from 'debug';

import { deriveAgentInterventionContinuationOperationId } from '@/business/server/agent-run/agentInterventionIdentity';
import type { AgentOperationModel } from '@/database/models/agentOperation';
import type { TopicModel } from '@/database/models/topic';
import { hasGoHistory } from '@/database/utils/turnBranch';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import type { AgentRuntimeService } from '@/server/services/agentRuntime';
// Imported from the module itself: tests mock the `agentRuntime` barrel.
import {
  isComposerSupersedableTrigger,
  type SupersedeKind,
  type SupersedeRecord,
} from '@/server/services/agentRuntime/foregroundOperation';
import { isOperationLeaseFresh } from '@/server/services/agentRuntime/operationLease';
import { releaseAgentRunSlot } from '@/server/services/agentRuntime/runSlots';
import { goEngineUnreachable } from '@/server/services/goAgentRuntime/admissionError';
import { redisService } from '@/server/services/redis';
import type { SteerQueueScope } from '@/server/services/redis/steerQueue';

import type { RunFacts } from '../runFacts';
import {
  acquireTopicStartReservation,
  conversationBusy,
  ForeignLiveRunError,
  TopicStartReservationError,
  TopicStartTopicNotFoundError,
} from '../topicStartReservation';
import type { InternalExecAgentParams } from '../types';

const log = debug('lobe-server:ai-agent-service');

/** An operation the Go engine executes. */
const isTurnId = (operationId: string) => isGoOperation(operationId);

export type MayStopRun = (operationId: string) => Promise<boolean>;

export interface TopicStartDeps {
  agentOperationModel: AgentOperationModel;
  agentRuntimeService: AgentRuntimeService;
  /** Ends a turn of the Go engine, which is gone or does not answer (see `goAgentRuntime/turn/leftTurn`). */
  endLeftTurn: (turnId: string, how: 'answered' | 'stopped') => Promise<void>;
  /** The caller's live top-level runs on one surface (see `steerQueue/liveRuns`). */
  findOwnLiveRuns?: (scope: SteerQueueScope) => Promise<string[]>;
  interruptTask: (params: {
    operationId?: string;
    topicId?: string;
  }) => Promise<{ deviceCancellationConfirmed?: boolean; success: boolean }>;
  /** Whether the Go engine answers about one of its turns (see `goAgentRuntime/turn/reach`). */
  isGoReachable: (turnId: string) => Promise<boolean>;
  /** Whether an operation still owns its conversation (see `steerQueue/liveRuns`). */
  isRunAlive: (operationId: string) => Promise<boolean>;
  /**
   * Asked right before a run is stopped for the start. It throws to refuse the
   * start, and answers false to leave the run alone.
   */
  mayStop?: MayStopRun;
  /**
   * The Go turn that holds a thread, or the topic itself. The one of a thread never claims the
   * topic marker.
   */
  readBranchTurn: (surface: { threadId?: string; topicId: string }) => Promise<string | undefined>;
  /** The turn's shared facts, when the caller runs inside one; the topic read joins it. */
  runFacts?: RunFacts;
  topicModel: TopicModel;
  userId: string;
  workspaceId?: string;
}

type TopicRow = Awaited<ReturnType<TopicModel['findById']>>;

const readTopic = (deps: TopicStartDeps, topicId: string) =>
  deps.runFacts
    ? deps.runFacts.topic(topicId, () => deps.topicModel.findById(topicId))
    : deps.topicModel.findById(topicId);

export interface SupersededOperation {
  holderId: string;
  kind: SupersedeKind;
}

/**
 * The run this start replaces. A composer send names it from client state, so
 * it is honored only when it is one of this user's runs on the same topic;
 * server-derived continuations are trusted as given.
 */
export const resolveReplacedOperationId = async (
  deps: TopicStartDeps,
  params: InternalExecAgentParams,
  topicId: string,
): Promise<string | undefined> => {
  const { replacesOperationId } = params;
  if (!replacesOperationId || !params.interactiveStart) return replacesOperationId;

  const replaced = await deps.agentOperationModel.findById(replacesOperationId);
  // Workspace reads are member-wide, so the row may be a teammate's run.
  return replaced?.topicId === topicId && replaced.userId === deps.userId
    ? replacesOperationId
    : undefined;
};

/** A stopped Go turn has little left to store, unless its worker is gone. */
const TURN_END_WAIT_MS = 10_000;
const TURN_END_POLL_MS = 100;

type Holder = NonNullable<Awaited<ReturnType<AgentOperationModel['findById']>>>;

const ENDED_STATUSES = new Set(['abandoned', 'done', 'error', 'interrupted']);

/** Whether a start carries the user's answer to calls of an earlier run. */
const isAnswer = (params: InternalExecAgentParams) =>
  !!(params.resumeApproval || params.resumeApprovals?.length || params.resumeToolResult);

/** The Go turn that holds the topic, also after a client took its mark off to wait for the user. */
const branchTurnOf = async (deps: TopicStartDeps, topic: TopicRow, topicId: string) =>
  hasGoHistory(topic?.metadata) ? deps.readBranchTurn({ topicId }) : undefined;

/**
 * Ends a turn of the Go engine on a server that has it no longer, or cannot reach it. There is
 * nothing to wait for, and the previous engine takes the conversation over.
 */
const takeOverLeftTurn = async (
  deps: TopicStartDeps,
  params: InternalExecAgentParams,
  topicId: string,
  holder: Holder,
): Promise<void> => {
  if (ENDED_STATUSES.has(holder.status)) return;
  // A server of the same database that still has the engine refreshes the lease of its turns.
  if (holder.userId !== deps.userId && holder.status === 'running' && isOperationLeaseFresh(holder))
    throw new ForeignLiveRunError(
      `Topic ${topicId} is driven by another member's running operation ${holder.id}`,
    );
  if (deps.mayStop && !(await deps.mayStop(holder.id))) return;
  const isAnswered = isAnswer(params) && holder.status.startsWith('waiting');
  log('execAgent: ending the turn %s the Go engine left on topic %s', holder.id, topicId);
  await deps.endLeftTurn(holder.id, isAnswered ? 'answered' : 'stopped');
  await releaseAgentRunSlot({ userId: holder.userId, workspaceId: deps.workspaceId }, holder.id);
  deps.runFacts?.invalidateTopic(topicId);
};

/**
 * Stops a Go turn another run takes over from, and waits until it let go of its
 * conversation: unlike the previous engine, it writes there up to its end. A
 * turn that waits for somebody or works for a background producer keeps the
 * conversation, unless the start names it as the one it replaces.
 */
const retireTurn = async (
  deps: TopicStartDeps,
  params: InternalExecAgentParams,
  topicId: string,
  holder: Holder,
  { forGo = false, replaced = false }: { forGo?: boolean; replaced?: boolean } = {},
): Promise<void> => {
  if (!readGoAgentRuntimeDeployment()) return takeOverLeftTurn(deps, params, topicId, holder);
  if (!(await deps.isRunAlive(holder.id))) return;
  const reason = `Topic ${topicId} is held by the turn ${holder.id}`;
  // Whoever goes on with the previous engine must not have to wait until the other one is back.
  if (!(await deps.isGoReachable(holder.id))) {
    if (!forGo) return takeOverLeftTurn(deps, params, topicId, holder);
    if (params.interactiveStart) throw goEngineUnreachable();
    conversationBusy(params, reason);
  }
  if (holder.userId !== deps.userId)
    throw new ForeignLiveRunError(
      `Topic ${topicId} is driven by another member's running operation ${holder.id}`,
    );
  if (!replaced && (holder.status !== 'running' || !isComposerSupersedableTrigger(holder.trigger)))
    conversationBusy(params, reason);

  if (deps.mayStop && !(await deps.mayStop(holder.id))) return;
  log('execAgent: superseding running turn %s on topic %s', holder.id, topicId);
  await deps.interruptTask({ operationId: holder.id, topicId });
  await releaseAgentRunSlot({ userId: deps.userId, workspaceId: deps.workspaceId }, holder.id);
  for (const until = Date.now() + TURN_END_WAIT_MS; Date.now() < until;) {
    if (!(await deps.isRunAlive(holder.id))) {
      deps.runFacts?.invalidateTopic(topicId);
      return;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, TURN_END_POLL_MS);
    });
  }
  conversationBusy(params, reason);
};

/**
 * Settle the run a start names as the one it replaces. The device process that
 * owned the topic may still hold a native Codex/CC writer: without this, two
 * `lh hetero exec` wrappers can resume the same thread.
 */
const settleReplacedRun = async (
  deps: TopicStartDeps,
  params: InternalExecAgentParams,
  topicId: string,
  operationId: string,
) => {
  if (isTurnId(operationId)) {
    const holder = await deps.agentOperationModel.findById(operationId);
    if (holder) return retireTurn(deps, params, topicId, holder, { replaced: true });
    if (!readGoAgentRuntimeDeployment()) return;
  }
  if (deps.mayStop && !(await deps.mayStop(operationId))) return;
  const interruption = await deps.interruptTask({ operationId, topicId });
  if (interruption.deviceCancellationConfirmed === false) {
    throw new Error('Replaced heterogeneous agent process did not confirm termination');
  }
  await releaseAgentRunSlot({ userId: deps.userId, workspaceId: deps.workspaceId }, operationId);
};

/**
 * Retire the foreground run that still owns the topic's `runningOperation`
 * before an interactive send starts the next one.
 *
 * The client is expected to stop a live run before sending (Stop / Send now)
 * or to queue the send until the run yields. When it misses one, nothing else
 * stops that run: `startOperation` overwrites the marker, and both runs keep
 * reading the same topic, interleave writes, and invalidate each other's
 * prompt cache, multiplying the conversation's cost for as long as the old
 * run lives.
 *
 * Runs inside the topic-start reservation so two fast sends cannot both read
 * the same stale holder. Only a `running` foreground run is retired; these
 * keep the existing behavior:
 * - a parked run (`waiting_for_human` etc.) — the send may be its answer;
 * - a background producer's run (task, cron, bot, …), see
 *   `isComposerSupersedableTrigger` in `agentRuntime/foregroundOperation`.
 *   A task-result wakeup or an Agent Signal run on the main spine is retired
 *   like a foreground run: the client never tracks it, so it cannot queue;
 * - a device-hosted Claude Code / Codex run: cancelling it waits up to 10s
 *   for the device, far past the reservation's ~3s retry budget, so a
 *   concurrent send would fail. Those settle through `replacesOperationId`
 *   before reserving.
 *
 * A send never retires another member's live run: in a workspace topic a
 * teammate may be driving it, so the start is refused with
 * {@link ForeignLiveRunError}. That also covers a teammate's device-hosted run.
 *
 * @returns the retired run and whether it had already been asked to stop, so
 * the caller can record the overlap on the new run.
 */
export const supersedeRunningForegroundOperation = async (
  deps: TopicStartDeps,
  params: InternalExecAgentParams,
  topicId: string,
  alreadyHandledOperationIds: (string | undefined)[],
  forGo = false,
): Promise<SupersededOperation | undefined> => {
  // Inside the reservation, so this read is fresh; the turn's later stages
  // reuse it unless an interrupt below rewrites the topic.
  const topic = await readTopic(deps, topicId);
  const marker = topic?.metadata?.runningOperation;
  // A client clears the marker of a turn that waits for its user, or whose engine it lost. The turn
  // still holds the branch. A start on the Go engine checks that when it takes the branch.
  const holderId =
    marker?.operationId ?? (forGo ? undefined : await branchTurnOf(deps, topic, topicId));
  if (!holderId || (alreadyHandledOperationIds.includes(holderId) && !isTurnId(holderId))) return;

  const holder = await deps.agentOperationModel.findById(holderId);
  // A Go turn keeps the topic across every wait, so nothing may start next to it.
  if (holder && isTurnId(holderId))
    return void (await retireTurn(deps, params, topicId, holder, { forGo }));
  if (holder?.status !== 'running') return;

  // A teammate's run the send would retire (or run next to, for a device
  // process) refuses the send. One whose lease froze is dead — often a
  // `running` row nothing will ever settle — and must not lock the topic, so
  // it keeps the behavior below.
  const heterogeneous = Boolean(marker?.heteroType);
  const refuseIfForeignAndAlive = () => {
    if (holder.userId === deps.userId || !isOperationLeaseFresh(holder, { heterogeneous })) return;
    throw new ForeignLiveRunError(
      `Topic ${topicId} is driven by another member's running operation ${holderId}`,
    );
  };

  if (heterogeneous) {
    refuseIfForeignAndAlive();
    return;
  }
  if (!isComposerSupersedableTrigger(holder.trigger)) return;
  refuseIfForeignAndAlive();
  if (deps.mayStop && !(await deps.mayStop(holderId))) return;

  // Read before interrupting: afterwards the sentinel is always set. The
  // read is diagnostic only, so a failure must not fail the send.
  let kind: SupersedeKind;
  try {
    kind = (await deps.agentRuntimeService.isOperationInterrupted(holderId))
      ? 'already_stopping'
      : 'client_missed';
  } catch (error) {
    console.error('[execAgent] failed to read interrupt state of %s:', holderId, error);
    kind = 'unknown';
  }

  log(
    'execAgent: superseding running foreground operation %s on topic %s (%s)',
    holderId,
    topicId,
    kind,
  );
  const interrupted = await deps.interruptTask({ operationId: holderId, topicId });
  // Interrupting rewrites the topic's metadata, so the row read above is
  // stale: the next stage of this turn reads the topic again.
  deps.runFacts?.invalidateTopic(topicId);
  // Unconfirmed only when the run has no runtime state left but its row has
  // not settled yet: nothing executes its next step, so the send proceeds
  // rather than failing on a run that cannot spend any more.
  if (!interrupted.success) {
    console.warn('[execAgent] supersede of %s was not confirmed', holderId, { topicId });
  }
  // The interrupted run settles at its next step boundary; free its slot now
  // so the send that replaces it is not refused for the run it just stopped.
  await releaseAgentRunSlot({ userId: deps.userId, workspaceId: deps.workspaceId }, holderId);
  return { holderId, kind };
};

/**
 * Persist the supersede on the new run's `metadata.supersede`, with the
 * client's view of its runs at send time. A `client_missed` supersede means
 * the client let a live run keep going — the case to investigate — so it is
 * also warned. Diagnostic only: a failure here never fails the send.
 */
export const recordSupersede = async (
  deps: TopicStartDeps,
  topicId: string,
  operationId: string,
  superseded: SupersededOperation,
  params: InternalExecAgentParams,
): Promise<void> => {
  const record: SupersedeRecord = {
    client: params.clientRunSnapshot,
    kind: superseded.kind,
    supersededAt: new Date().toISOString(),
    supersededOperationId: superseded.holderId,
  };

  if (superseded.kind === 'client_missed') {
    console.warn('[execAgent] client missed a running foreground operation', {
      client: params.clientRunSnapshot,
      operationId,
      supersededOperationId: superseded.holderId,
      topicId,
    });
  }

  try {
    await deps.agentOperationModel.mergeMetadata(operationId, { supersede: record });
  } catch (error) {
    console.error('[execAgent] failed to record supersede on %s:', operationId, error);
  }
};

/**
 * Make room for a turn of the Go engine, which takes the conversation in the
 * transaction that writes it and needs no reservation: settle the run it
 * replaces, or the live run a person's send takes over from.
 */
export const retireLiveRun = async (
  deps: TopicStartDeps,
  params: InternalExecAgentParams,
): Promise<void> => {
  const { appContext, interactiveStart, turnSource, topicStartOwnerOperationId } = params;
  const topicId = appContext?.topicId;
  // A child works next to its parent, which waits for it.
  if (!topicId || turnSource?.kind === 'child' || topicStartOwnerOperationId) return;

  const replaced = await resolveReplacedOperationId(deps, params, topicId);
  if (replaced) {
    const holder = isTurnId(replaced) ? await deps.agentOperationModel.findById(replaced) : null;
    if (holder) await retireTurn(deps, params, topicId, holder, { forGo: true, replaced: true });
    else await settleReplacedRun(deps, params, topicId, replaced);
  }
  if (interactiveStart && !appContext.threadId && !appContext.newThread)
    await supersedeRunningForegroundOperation(deps, params, topicId, [replaced], true);
};

/** How long a start waits for another start on the same thread to finish. */
const THREAD_START_WAIT_MS = 3000;

/**
 * Start a run on an existing thread inside the thread's start fence.
 *
 * A server-started queued follow-up (`queuedSuccessor`, not interactive) must
 * hold the fence and finds no other live run of the user's on the thread, as
 * one step — otherwise it fails and its follow-ups go back to the queue,
 * instead of starting next to a run the user just sent. A person at the
 * composer only waits briefly for the fence and is never refused.
 */
const startOnThread = async (
  deps: TopicStartDeps,
  params: InternalExecAgentParams,
  surface: { threadId: string; topicId: string },
  run: (params: InternalExecAgentParams) => Promise<ExecAgentResult>,
): Promise<ExecAgentResult> => {
  const queuedSuccessor = !!params.queuedSuccessor && !params.interactiveStart;
  const owner = `thread-start-${nanoid()}`;
  const fence = await redisService.threadStartFence.acquire(
    surface.threadId,
    owner,
    THREAD_START_WAIT_MS,
  );

  try {
    if (queuedSuccessor) {
      if (fence !== 'held') {
        throw new TopicStartReservationError(
          `Thread ${surface.threadId} is busy starting another run`,
        );
      }
      const live = (await deps.findOwnLiveRuns?.({ ...surface, userId: deps.userId })) ?? [];
      if (live.length > 0) {
        throw new TopicStartReservationError(
          `Thread ${surface.threadId} already has a live run (${live[0]})`,
        );
      }
    }
    // Threads may hold several runs of the previous engine, but a Go turn owns
    // its branch: another writer there would break the history it works on.
    const topic = await readTopic(deps, surface.topicId);
    const turnId = hasGoHistory(topic?.metadata) ? await deps.readBranchTurn(surface) : undefined;
    if (turnId) {
      const isDeployed = !!readGoAgentRuntimeDeployment();
      const isHeld = async () => isDeployed && (await deps.isRunAlive(turnId));
      const isLeft = !isDeployed || ((await isHeld()) && !(await deps.isGoReachable(turnId)));
      if (isLeft && (params.interactiveStart || isAnswer(params))) {
        const holder = await deps.agentOperationModel.findById(turnId);
        if (holder) await takeOverLeftTurn(deps, params, surface.topicId, holder);
      }
      if (await isHeld())
        throw new ForeignLiveRunError(`Thread ${surface.threadId} is running on its Go worker`);
    }
    return await run({ ...params, threadStartFenceHeld: fence === 'held' });
  } finally {
    if (fence === 'held') await redisService.threadStartFence.release(surface.threadId, owner);
  }
};

/**
 * Claim the topic for a new run, then start it through `run`.
 *
 * Thread runs and topic-less runs start directly. A topic run first settles
 * the run it replaces, takes the topic-start reservation, retires a live
 * foreground run on an interactive send, and releases the reservation once
 * `run` returns.
 */
export const runWithTopicStart = async (
  deps: TopicStartDeps,
  params: InternalExecAgentParams,
  run: (params: InternalExecAgentParams) => Promise<ExecAgentResult>,
): Promise<ExecAgentResult> => {
  const topicId = params.appContext?.topicId;
  const interventionReservationId = params.approvalResolutionRequestId
    ? deriveAgentInterventionContinuationOperationId({
        resolutionRequestId: params.approvalResolutionRequestId,
        userId: deps.userId,
        workspaceId: deps.workspaceId,
      })
    : undefined;
  if (
    interventionReservationId &&
    params.topicStartReservationId &&
    params.topicStartReservationId !== interventionReservationId
  ) {
    throw new Error('Intervention continuation reservation identity conflict');
  }
  const reservationId =
    interventionReservationId ?? params.topicStartReservationId ?? `agent-start-${nanoid()}`;
  const isInterventionThreadStart = Boolean(
    topicId &&
    params.appContext?.threadId &&
    interventionReservationId &&
    params.approvalResolutionRequestId,
  );
  // Thread runs are isolated under an explicit parent message and do not
  // advance the topic's main spine. They may start while their parent
  // operation owns `runningOperation` (for example callAgent/callSubAgent),
  // so making them wait for the topic-start claim deadlocks the child start.
  // Go creates its isolation thread inside the admission transaction. Waiting
  // for the parent to clear the main topic marker here would deadlock it.
  if (!topicId || params.turnSource?.kind === 'child') return run(params);
  if (params.appContext?.threadId && !isInterventionThreadStart) {
    return startOnThread(deps, params, { threadId: params.appContext.threadId, topicId }, run);
  }

  const replacesOperationId = isInterventionThreadStart
    ? undefined
    : await resolveReplacedOperationId(deps, params, topicId);

  if (replacesOperationId) await settleReplacedRun(deps, params, topicId, replacesOperationId);
  const replacesTurn = !!replacesOperationId && isTurnId(replacesOperationId);
  const reserved = await acquireTopicStartReservation({
    allowSameReservationReentry: !params.approvalResolutionRequestId,
    // A stopped Go turn settles in its own worker and only then frees the
    // topic, so its replacement waits here instead of taking the marker over.
    replacesOperationId: replacesTurn ? undefined : replacesOperationId,
    allowRunningOperationId: params.topicStartOwnerOperationId,
    // A thread continuation shares the topic row but never owns/replaces its
    // main runningOperation anchor. It uses only the short initializer fence.
    ignoreRunningOperation: isInterventionThreadStart || (params.interactiveStart && !replacesTurn),
    reservationId,
    topicId,
    topicModel: deps.topicModel,
  });

  if (!reserved) {
    throw new TopicStartTopicNotFoundError(topicId);
  }

  try {
    const superseded =
      params.interactiveStart && !isInterventionThreadStart
        ? await supersedeRunningForegroundOperation(deps, params, topicId, [
            replacesOperationId,
            params.topicStartOwnerOperationId,
          ])
        : undefined;
    // Its mark may be gone while it waits for the user. A background start waits for its end.
    if (!params.interactiveStart && !isInterventionThreadStart) {
      const topic = await readTopic(deps, topicId);
      const turnId = await branchTurnOf(deps, topic, topicId);
      if (turnId && readGoAgentRuntimeDeployment() && (await deps.isRunAlive(turnId)))
        conversationBusy(params, `Topic ${topicId} is held by the turn ${turnId}`);
    }
    const result = await run({
      ...params,
      followsStoppedRun: Boolean(superseded || replacesOperationId),
      topicStartReservationId: reservationId,
    });
    if (superseded) {
      await recordSupersede(deps, topicId, result.operationId, superseded, params);
    }
    return result;
  } finally {
    await deps.topicModel.releaseTaskCallbackReservation(topicId, reservationId);
  }
};
