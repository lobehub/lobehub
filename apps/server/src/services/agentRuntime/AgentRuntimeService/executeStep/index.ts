import { performance as nodePerformance } from 'node:perf_hooks';

import {
  type AgentRuntimeContext,
  getLlmCallCount,
  type SandboxContextSnapshot,
} from '@lobechat/agent-runtime';
import type { SkillIndexSnapshot } from '@lobechat/context-engine';
import type { AgentDocumentIndexSnapshot } from '@lobechat/context-engine/agent-document';
import { context as otelContext, trace as otelTrace } from '@lobechat/observability-otel/api';
import {
  buildInvokeAgentAttributes,
  buildInvokeAgentResultAttributes,
  invokeAgentSpanName,
  tracer as agentRuntimeTracer,
} from '@lobechat/observability-otel/modules/agent-runtime';
import type { UIChatMessage } from '@lobechat/types';
import debug from 'debug';

import { LocalQueueServiceImpl } from '@/server/services/queue/impls';
import { createStepObservation, recordStepToolUsage } from '@/server/utils/agentLoopObservation';

import { hookDispatcher } from '../../hooks';
import {
  type AgentExecutionParams,
  type AgentExecutionResult,
  type AgentStepContinuation,
  type DeferredMessagePatch,
} from '../../types';
import { STEP_LOCK_TTL_SECONDS } from '../constants';
import { StepOwnershipLostError } from '../executionErrors';
import { isRunOwnerBanned } from '../ownerBanGate';
import { isShareRunRevoked } from '../shareRunGate';
import type { AgentRuntimeServiceContext } from '../types';
import { createStepLockOwner } from '../utils';
import { startStepAbortPoll, type StepAbortPoll } from './abortPoll';
import { finishOperation } from './completion';
import { scheduleNextStep } from './continuation';
import { runPendingInit } from './deferredInit';
import { failStep } from './failure';
import {
  handleStepLockConflict,
  replayPendingInterventionLifecycle,
  runLockFreeDelivery,
  settleSkippedStep,
  skipUnrunnableStep,
} from './guards';
import { dispatchAfterStepHooks, dispatchBeforeStepHooks, persistStepTracking } from './hooks';
import { publishDeferredMessagePatch, stepMessagesScopeKey } from './messagePatch';
import { prepareStepInput } from './prepare';
import { startRunMeterSignal } from './runMeterSignal';
import { startRunSlotLease } from './runSlotLease';
import { runAndReconcileStep, saveAndPublishStep } from './runStep';
import { logSlowStepPhases } from './slowStepLog';

const log = debug('lobe-server:agent-runtime-service');

/** What this module reads off the service. */
export type ExecuteStepDeps = Pick<
  AgentRuntimeServiceContext,
  | 'agentOperationModel'
  | 'baseURL'
  | 'buildShareAbortResult'
  | 'calculatePriority'
  | 'calculateStepDelay'
  | 'completionLifecycle'
  | 'computeDeviceContext'
  | 'coordinator'
  | 'createAgentRuntime'
  | 'delegate'
  | 'determineCompletionReason'
  | 'expireClientLlmWait'
  | 'handleGroupMemberTimeout'
  | 'handleSubAgentTimeout'
  | 'humanIntervention'
  | 'injectQueuedFollowUp'
  | 'parkForClientLlm'
  | 'publishSubAgentProgress'
  | 'queryStepEntryMessages'
  | 'queryUiMessages'
  | 'queueService'
  | 'readQueuedMessagesFlag'
  | 'recordInterventionLifecycleCompletion'
  | 'refreshMessagesFromDB'
  | 'resolveAsyncToolResumeParentMessageId'
  | 'serverDB'
  | 'shouldContinueExecution'
  | 'shouldReplayPendingInterventionLifecycle'
  | 'startStepLockHeartbeat'
  | 'streamManager'
  | 'traceRecorder'
  | 'tryResumeParentFromAsyncTool'
  | 'userId'
  | 'usesGatewayMessagePatch'
  | 'workspaceId'
>;

/**
 * Commit only while this attempt still owns the operation: a step whose LLM
 * call outlived the lock TTL may have been claimed by a redelivery meanwhile,
 * and both attempts committing would run two chains of the same operation. A
 * refresh that cannot reach Redis refuses too.
 *
 * Not atomic with the save: a lock that expires between this refresh and the
 * write can still let a second owner commit. Nor are LLM or tool calls already
 * in flight interrupted; losing the lock only stops the commit.
 */
async function assertStepOwnership(
  deps: ExecuteStepDeps,
  operationId: string,
  stepIndex: number,
  stepLockOwner: string,
): Promise<void> {
  let refreshed: boolean;
  let cause: unknown;
  try {
    refreshed = await deps.coordinator.refreshStepLock(
      operationId,
      stepIndex,
      STEP_LOCK_TTL_SECONDS,
      stepLockOwner,
    );
  } catch (error) {
    refreshed = false;
    cause = error;
  }
  if (refreshed) return;

  // The new owner records the trace from here; our partial would roll it back.
  deps.traceRecorder.discardPartial();
  throw new StepOwnershipLostError(operationId, stepIndex, { cause });
}

/**
 * Execute Agent step
 */
export async function executeStep(
  deps: ExecuteStepDeps,
  params: AgentExecutionParams,
): Promise<AgentExecutionResult> {
  const {
    operationId,
    stepIndex,
    resumeClientLlm,
    externalRetryCount = 0,
    inlineContinuation = false,
    retainStepLock = false,
    stepLockOwner: providedStepLockOwner,
  } = params;

  // The message patch still owed to the client: the previous inline step's on
  // entry, this step's own once it defers one. Each exit that does not hand it
  // on publishes it, reading the topic for its "after" side when no entry read
  // is there to serve.
  let pendingMessagePatch: DeferredMessagePatch | undefined = params.deferredMessagePatch;
  const flushPendingMessagePatch = async (entry?: {
    scopeKey: string;
    uiMessages?: UIChatMessage[];
  }) => {
    const patch = pendingMessagePatch;
    pendingMessagePatch = undefined;
    if (patch) await publishDeferredMessagePatch(deps, operationId, patch, entry);
  };
  // For the exits ahead of the step's `finally`, which is what drains the
  // gateway pushes otherwise: an undrained push can be lost with the invocation.
  const settlePendingMessagePatch = async () => {
    if (!pendingMessagePatch) return;
    await flushPendingMessagePatch();
    await deps.streamManager.drainPushes?.(operationId);
  };

  // Every phase below is timed, so a step's log line accounts for its whole wall time.
  const stepObservation = createStepObservation(operationId, stepIndex);
  const timer = stepObservation.timer;

  const refreshLease = () =>
    timer.time('touchRunning', () =>
      deps.agentOperationModel.touchRunning(operationId).catch((error) => {
        log('[%s][%d] Operation lease refresh failed: %O', operationId, stepIndex, error);
        return false;
      }),
    );
  // Only a `running` row is refreshed, so success also answers the terminal-row
  // guard. A failure answers nothing and leaves that guard to read the row.
  const leaseRefreshed = params.ownsStepLock ? await refreshLease() : false;

  const lockFree = await timer.time('lockFreeDelivery', () =>
    runLockFreeDelivery(deps, params, { knownRunning: leaseRefreshed }),
  );
  if (lockFree) {
    await timer.time('messagePatch', settlePendingMessagePatch);
    return stepObservation.finishWith('lock-free', lockFree);
  }

  // ===== Distributed lock: prevent duplicate execution from QStash retries =====
  const stepLockOwner = providedStepLockOwner ?? createStepLockOwner(operationId, stepIndex);
  const claimed = await timer.time('claimLock', () =>
    deps.coordinator.tryClaimStep(operationId, stepIndex, STEP_LOCK_TTL_SECONDS, stepLockOwner),
  );
  if (!claimed) {
    await timer.time('messagePatch', settlePendingMessagePatch);
    const conflict = await timer.time('lockConflict', () => handleStepLockConflict(deps, params));
    return stepObservation.finishWith(conflict.locked ? 'locked' : 'stale', conflict);
  }

  if (!leaseRefreshed) await refreshLease();
  // Bound to the step so each tick reports its real interval into this step's line.
  const stopStepLockHeartbeat = stepObservation.bind('heartbeat', () =>
    deps.startStepLockHeartbeat(operationId, stepIndex, stepLockOwner),
  );
  // Only a queue that redelivers a failed step can retry a refused commit, and
  // only there can a second delivery own the step at all. The local queue drops
  // a failed callback and the sync path has no queue: fencing them would strand
  // the run on a Redis blip.
  const commitFenced =
    !!deps.queueService && !(deps.queueService.getImpl() instanceof LocalQueueServiceImpl);
  const assertOwnership = commitFenced
    ? () => assertStepOwnership(deps, operationId, stepIndex, stepLockOwner)
    : undefined;

  // Hoisted so the shared `finally` can stop it on every exit path — an
  // orphaned poll would keep reading Redis for a step that is long gone.
  let abortPoll: StepAbortPoll | undefined;
  let stopRunSlotLease: (() => void) | undefined;
  let stopRunMeterSignal: (() => void) | undefined;

  // Hoisted so the error-path snapshot finalize can record an
  // approximate startedAt for the failing step. The inner `startAt` at the
  // runtime.step() call site stays as the authoritative start for the
  // success path.
  const stepStartAt = Date.now();

  // Hoisted so the shared `finally` knows whether the next step stays in this
  // invocation. When it does, the accumulated trace partial stays in memory;
  // on every other exit some other process reads it, so it has to be durable.
  let handedOffInline = false;

  // OTel invoke_agent span. Wraps the entire step body so child spans
  // (chat / execute_tool / context_engineering) auto-nest via the active
  // context. Started with minimal attrs; agent/model/topic are added once
  // agentState is loaded.
  const invokeAgentSpan = agentRuntimeTracer.startSpan(invokeAgentSpanName(), {
    attributes: buildInvokeAgentAttributes({ operationId, stepIndex }),
  });
  const invokeAgentCtx = otelTrace.setSpan(otelContext.active(), invokeAgentSpan);
  const stepEventLoop = nodePerformance.eventLoopUtilization();

  try {
    return await otelContext.with(invokeAgentCtx, async () => {
      log('[%s][%d] Start step executing...', operationId, stepIndex);

      // Load agent state BEFORE publishing step_start so we can attach the
      // canonical UIChatMessage snapshot to the event payload. step_start
      // fires after the previous step's DB writes are awaited durable, so
      // the snapshot query here reflects strongly-consistent state — that's
      // the contract that lets the client treat the pushed uiMessages as
      // the source of truth instead of doing its own refetch.
      const agentState = await timer.time('loadAgentState', () =>
        deps.coordinator.loadAgentState(operationId),
      );

      if (!agentState) {
        throw new Error(`Agent state not found for operation ${operationId}`);
      }
      stopRunSlotLease = startRunSlotLease(
        { userId: deps.userId, workspaceId: deps.workspaceId },
        agentState,
      );

      // A run created without its init still carries the turn's request: run
      // that init here, after the step claim and before anything is published.
      let deferredInitContext: AgentRuntimeContext | undefined;
      const pendingRequest = agentState.request;
      if (pendingRequest) {
        // Preparing the turn is the run's work too, and only a run that has not started has one.
        stopRunMeterSignal = startRunMeterSignal(deps.userId, agentState);
        // The init writes this turn's messages and may end the step; neither
        // belongs to the previous step's patch.
        await timer.time('messagePatch', () => flushPendingMessagePatch());
        const init = await timer.time('init', () =>
          runPendingInit(
            {
              abortOwnerBannedRun: (state) =>
                deps.buildShareAbortResult(operationId, state, 'owner-banned'),
              abortShareRun: (state) => deps.buildShareAbortResult(operationId, state),
              agentOperationModel: deps.agentOperationModel,
              coordinator: deps.coordinator,
              isOwnerBanned: () =>
                isRunOwnerBanned(deps.serverDB, deps.userId, operationId, stepIndex),
              isShareRunRevoked: (state) =>
                isShareRunRevoked(
                  deps.delegate.verifyShareRunStillAuthorized,
                  operationId,
                  stepIndex,
                  state,
                ),
              runDeferredInit: deps.delegate.runDeferredInit,
              settleSkippedStep: (state) => settleSkippedStep(deps, operationId, state),
            },
            { agentState, operationId, request: pendingRequest, stepIndex },
          ),
        );
        if (init.result) return stepObservation.markExit('init-ended', init.result);
        deferredInitContext = init.context;
      }

      const replayed = await timer.time('replayIntervention', () =>
        replayPendingInterventionLifecycle(deps, {
          agentState,
          externalRetryCount,
          operationId,
          stepIndex,
        }),
      );
      if (replayed) return stepObservation.markExit('replayed', replayed);

      const gatewayMessagePatchEnabled = deps.usesGatewayMessagePatch(agentState);
      const { uiMessages: stepStartUiMessages, messages: stepEntryMessages } = await timer.time(
        'queryMessages',
        () => deps.queryStepEntryMessages(agentState, params.messageRowCache),
      );
      // The previous step's patch ends at this read. It goes out first: the
      // client checks `step_start`'s `messageRevision` against the last patch
      // it applied, and a gap makes it refetch the whole topic.
      await timer.time('messagePatch', () =>
        flushPendingMessagePatch({
          scopeKey: stepMessagesScopeKey(agentState),
          uiMessages: stepStartUiMessages,
        }),
      );
      await timer.time('publishStepStart', () =>
        deps.streamManager.publishStreamEvent(operationId, {
          data: {
            ...(gatewayMessagePatchEnabled
              ? { messageRevision: stepIndex }
              : { ...(stepStartUiMessages !== undefined && { uiMessages: stepStartUiMessages }) }),
            // User-facing metric: completed LLM calls, independent of the
            // execution `stepIndex` used for scheduling/idempotency.
            llmCalls: getLlmCallCount(agentState),
          },
          stepIndex,
          type: 'step_start',
        }),
      );

      agentState.metadata = {
        ...agentState.metadata,
        externalRetryCount,
      };

      // Enrich invoke_agent span with agent identity now that state is loaded.
      const stateAgentConfig = agentState.world?.agent as
        { description?: string | null; title?: string | null } | undefined;
      const stateModel = agentState.modelRuntimeConfig?.model;
      const stateProvider = agentState.modelRuntimeConfig?.provider;
      invokeAgentSpan.updateName(invokeAgentSpanName(stateAgentConfig?.title ?? undefined));
      invokeAgentSpan.setAttributes(
        buildInvokeAgentAttributes({
          agentDescription: stateAgentConfig?.description ?? undefined,
          agentId: agentState.origin?.agentId,
          agentName: stateAgentConfig?.title ?? undefined,
          conversationId: agentState.origin?.topicId,
          operationId,
          provider: stateProvider,
          requestModel: stateModel,
          stepIndex,
        }),
      );

      const skipped = await timer.time('skipCheck', () =>
        skipUnrunnableStep(deps, {
          agentState,
          operationId,
          resumeClientLlm,
          stepIndex,
        }),
      );
      if (skipped) {
        return stepObservation.markExit(
          agentState.stepCount > stepIndex ? 'stale' : 'skipped',
          skipped,
        );
      }

      // Only a step that runs reports work: a redelivered one can find the run parked.
      stopRunMeterSignal ??= startRunMeterSignal(deps.userId, agentState);

      const beforeStepSignalEvents = await timer.time('beforeStepHooks', () =>
        dispatchBeforeStepHooks(deps, {
          agentState,
          operationId,
          stepIndex,
        }),
      );

      // Per-step buffer for context engine input/output. Populated by the
      // `tracingContextEngine` callback passed into the executor context;
      // consumed by traceRecorder.appendStep below. Routing CE this way keeps
      // its heavy payload (agentDocuments, systemRole, …) out of
      // `stepResult.events` and therefore out of the Redis state pipeline.
      //
      // Context: contextEngine.input (agentDocuments) was ~2.7MB/step,
      // hitting Upstash Redis 10MB limit. Bypassing events keeps the heavy
      // payload in trace only, reducing per-step Redis state by ~500x.
      let contextEnginePayload: { input: unknown; metadata?: unknown; output: unknown } | undefined;
      // Agent-document and skill index snapshots the step pinned, written into
      // the state it saves so the next step renders the same index and change notes.
      let agentDocumentIndex: AgentDocumentIndexSnapshot | undefined;
      let skillIndex: SkillIndexSnapshot | undefined;
      let sandboxContext: SandboxContextSnapshot | undefined;

      // Create Agent and Runtime instances
      // Use agentState.metadata which contains the full app context (topicId, agentId, etc.)
      // operationMetadata only contains basic fields (agentConfig, modelRuntimeConfig, userId)
      const stepAbortPoll = startStepAbortPoll(deps, operationId, stepIndex);
      abortPoll = stepAbortPoll;

      const { runtime } = await timer.time('createRuntime', () =>
        deps.createAgentRuntime({
          abortSignal: stepAbortPoll.signal,
          agentState,
          bindAgentDocumentIndex: (snapshot) => {
            agentDocumentIndex = snapshot;
          },
          bindSandboxContext: (snapshot) => {
            sandboxContext = snapshot;
          },
          bindSkillIndex: (snapshot) => {
            skillIndex = snapshot;
          },
          operationId,
          stepIndex,
          tracingContextEngine: (input, output, metadata) => {
            contextEnginePayload = { input, metadata, output };
          },
        }),
      );

      const input = await timer.time('prepare', () =>
        prepareStepInput(deps, {
          agentState,
          deferredInitContext,
          params,
          stepEntryMessages,
        }),
      );
      const { currentContext } = input;
      // The runtime clones the state, but copy what the tool time per step is diffed against.
      const toolUsageBefore = {
        byTool: agentState.usage?.tools?.byTool?.map((tool) => ({ ...tool })),
      };

      // Includes the LLM call and tool execution, so it is left out of the slow-step total.
      const { startAt, stepResult } = await timer.time('runStep', () =>
        runAndReconcileStep(deps, {
          ...input,
          assertOwnership,
          operationId,
          runtime,
          stepIndex,
        }),
      );
      recordStepToolUsage(stepObservation, toolUsageBefore, stepResult.newState.usage?.tools);
      if (agentDocumentIndex || skillIndex || sandboxContext) {
        stepResult.newState.binding = {
          ...stepResult.newState.binding,
          ...(agentDocumentIndex && { agentDocumentIndex }),
          ...(sandboxContext && { sandboxContext }),
          ...(skillIndex && { skillIndex }),
        };
      }

      const { content, deferredMessagePatch, shouldContinue, stepPresentationData, toolsCalling } =
        await timer.time('saveAndPublish', () =>
          saveAndPublishStep(deps, {
            assertOwnership,
            deferMessagePatch: inlineContinuation && !!deps.queueService,
            messageRowCache: params.messageRowCache,
            gatewayMessagePatchEnabled,
            operationId,
            startAt,
            stepIndex,
            stepResult,
            stepStartUiMessages,
          }),
        );
      pendingMessagePatch = deferredMessagePatch;

      const afterStepSignalEvents = await timer.time('afterStepHooks', () =>
        dispatchAfterStepHooks(deps, {
          content,
          operationId,
          shouldContinue,
          stepIndex,
          stepPresentationData,
          stepResult,
          toolsCalling,
        }),
      );

      await timer.time('appendTrace', () =>
        deps.traceRecorder.appendStep(operationId, {
          afterStepSignalEvents,
          agentState,
          beforeStepSignalEvents,
          contextEngine: contextEnginePayload,
          currentContext,
          externalRetryCount,
          presentation: stepPresentationData,
          startedAt: startAt,
          stepIndex,
          stepResult,
        }),
      );

      await timer.time('persistStepTracking', () =>
        persistStepTracking(deps, {
          content,
          operationId,
          shouldContinue,
          stepIndex,
          stepResult,
          toolsCalling,
        }),
      );

      let nextStepScheduled = false;
      let continuation: AgentStepContinuation | undefined;
      if (shouldContinue && stepResult.nextContext && deps.queueService) {
        const scheduled = await timer.time('scheduleNextStep', () =>
          scheduleNextStep(deps, {
            // Another invocation's `step_start` must not overtake this step's patch.
            beforeQueue: () => flushPendingMessagePatch(),
            inlineContinuation,
            operationId,
            stepIndex,
            stepResult,
          }),
        );
        continuation = scheduled.continuation;
        nextStepScheduled = scheduled.nextStepScheduled;
        if (scheduled.handedOffInline) handedOffInline = true;
      }

      // The next step runs here, so the patch goes on with it.
      const handedOnMessagePatch = continuation ? pendingMessagePatch : undefined;
      if (handedOnMessagePatch) pendingMessagePatch = undefined;

      // Record final agent-level usage on the invoke_agent span. Done on every
      // step so partial trees (e.g. interrupted runs) still carry the
      // last-known token counters.
      invokeAgentSpan.setAttributes(
        buildInvokeAgentResultAttributes({
          inputTokens: stepResult.newState.usage?.llm?.tokens?.input,
          outputTokens: stepResult.newState.usage?.llm?.tokens?.output,
          stepCount: stepResult.newState.stepCount,
        }),
      );

      if (!shouldContinue) {
        // The run parks or ends now; a later tick would report it at work again.
        stopRunMeterSignal?.();
        await timer.time('finishOperation', () =>
          finishOperation(deps, { invokeAgentSpan, operationId, stepIndex, stepResult }),
        );
      }

      return {
        continuation,
        ...(handedOnMessagePatch && { deferredMessagePatch: handedOnMessagePatch }),
        nextStepScheduled,
        state: stepResult.newState,
        stepResult,
        success: true,
      };
    });
  } catch (error) {
    stepObservation.exit = 'failed';
    stopRunMeterSignal?.();
    // Ahead of the failure's own events, `agent_runtime_end` among them.
    await timer.time('messagePatch', () => flushPendingMessagePatch());
    return await timer.time('failStep', () =>
      failStep(deps, {
        error,
        externalRetryCount,
        invokeAgentSpan,
        operationId,
        stepIndex,
        stepStartAt,
      }),
    );
  } finally {
    // Per-worker interceptors are recreated on the next step; retain unrelated callbacks.
    hookDispatcher.unregisterRuntimeToolHooks(operationId);
    invokeAgentSpan.end();
    logSlowStepPhases(
      operationId,
      stepIndex,
      timer,
      nodePerformance.eventLoopUtilization(stepEventLoop).utilization,
    );
    abortPoll?.stop();
    stopRunSlotLease?.();
    stopRunMeterSignal?.();
    stopStepLockHeartbeat();
    // Any exit above that neither published nor handed the patch on, e.g. a
    // replayed intervention lifecycle.
    await timer.time('messagePatch', () => flushPendingMessagePatch());
    // Parked runs (human input, async tools) and finished ones are read back
    // by a different invocation, so the partial cannot stay in memory only.
    // An inline hand-off keeps it: the next step runs on this recorder.
    if (!handedOffInline) {
      await timer.time('flushPartial', () => deps.traceRecorder.flushPartial());
      // Same boundary for the stream: an issued push is only guaranteed to
      // reach the gateway while this invocation is still running.
      await timer.time('drainPushes', () => deps.streamManager.drainPushes?.(operationId));
    }
    // The inline step loop keeps the lock across step boundaries — releasing
    // here would open a window for a stale redelivery to claim it mid-run.
    // Its caller releases once, in a `finally`, for the whole invocation.
    if (!retainStepLock) {
      await timer.time('releaseLock', () =>
        deps.coordinator.releaseStepLock(operationId, stepIndex, stepLockOwner),
      );
    }
    stepObservation.finish();
  }
}
