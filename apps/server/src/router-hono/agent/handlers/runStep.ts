import { getLlmCallCount } from '@lobechat/agent-runtime';
import debug from 'debug';
import { eq } from 'drizzle-orm';
import type { Context } from 'hono';

import { getServerDB } from '@/database/core/db-adaptor';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { MessageRowCache } from '@/database/models/message';
import { agentOperations } from '@/database/schemas/agentOperations';
import { AgentRuntimeCoordinator } from '@/server/modules/AgentRuntime';
import {
  AbandonOperationService,
  type AgentExecutionResult,
  type AgentStepContinuation,
  scheduleOpportunisticInterventionExpirySweep,
  scheduleOpportunisticStaleSweep,
  scheduleOpportunisticVerifySweep,
} from '@/server/services/agentRuntime';
import { AiAgentService } from '@/server/services/aiAgent';
import { scheduleInboundWebhookSweep } from '@/server/services/inboundWebhook/sweep';
import {
  noteAgentDelivery,
  noteDeliveryBoundaryWait,
  noteDeliveryRequeue,
  runInAgentDelivery,
} from '@/server/utils/agentLoopObservation';
import { runWithInvocationDeadline } from '@/server/utils/invocationDeadline';
import {
  flushScheduledWork,
  holdUntilSettled,
  runAsLongWork,
  runWithScheduledWorkScope,
} from '@/server/utils/scheduleAfterResponse';

import { STEP_INVOCATION_MAX_DURATION_MS } from '../invocationBudget';
import { resumeAbandonedParent } from './resumeAbandonedParent';

const log = debug('lobe-server:agent:run-step');

/**
 * Latest point in an invocation at which a new step may START, in ms.
 *
 * Every step boundary used to cost a full queue round-trip — measured at ~2.9s
 * p50 across production traces, which is 13% of all agent-run wall time and
 * more than a quarter of it for multi-step operations. Running consecutive
 * steps inside one invocation removes that cost; this deadline is what keeps
 * the invocation inside the platform's function timeout.
 *
 * The deadline only decides whether a step may START; a step that starts just
 * under it still runs to completion, so what protects the invocation is the
 * headroom between this deadline and the route's `maxDuration`. That headroom
 * has to cover a long LLM step, and step length varies a lot by model: most
 * models finish LLM steps within ~40s at p99, but some run into several
 * minutes (one model family measured ~317s at p99, ~439s max).
 *
 * 450s leaves 1350s of headroom under the 1800s invocation. A server LLM call
 * still streaming 60s before the kill is stopped and fails the operation with
 * `LlmStepTimeout` (see `serverCallLlmAttempt`), so keep this conservative and
 * raise it only alongside `STEP_INVOCATION_MAX_DURATION_MS`. Once past the
 * deadline the pending step goes back to the queue and a fresh invocation
 * picks it up.
 */
const INLINE_STEP_START_DEADLINE_MS = Number(process.env.AGENT_INLINE_STEP_DEADLINE_MS ?? 450_000);

/**
 * Longest the loop waits at a step boundary for work the previous step
 * deferred with `after()`.
 *
 * That work includes settling the step's budget hold, which has to finish
 * before the next step reserves again. It normally takes well under a second.
 * The cap only stops one stuck telemetry call from stalling the operation;
 * anything still running keeps going.
 */
const STEP_BOUNDARY_FLUSH_TIMEOUT_MS = 10_000;

/** One invocation spans many steps, so what a step starts does not wait for its response. */
const runStepLoop = <T>(loop: () => Promise<T>) =>
  runAsLongWork(() => runWithScheduledWorkScope(loop));

const toIsoString = (value: Date | string | null | undefined): null | string => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return value;
};

const getQStashMessageId = (c: Context): string | undefined =>
  c.req.header('upstash-message-id') ??
  c.req.header('upstash-messageid') ??
  c.req.header('message-id');

async function getOperationRowDiagnostic(operationId: string) {
  try {
    const serverDB = await getServerDB();
    const [row] = await serverDB
      .select({
        completedAt: agentOperations.completedAt,
        startedAt: agentOperations.startedAt,
        status: agentOperations.status,
        stepCount: agentOperations.stepCount,
        traceS3Key: agentOperations.traceS3Key,
        updatedAt: agentOperations.updatedAt,
      })
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId))
      .limit(1);

    return {
      completedAt: toIsoString(row?.completedAt),
      exists: Boolean(row),
      startedAt: toIsoString(row?.startedAt),
      status: row?.status ?? null,
      stepCount: row?.stepCount ?? null,
      traceS3KeyPresent: Boolean(row?.traceS3Key),
      updatedAt: toIsoString(row?.updatedAt),
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      exists: null,
      status: null,
    };
  }
}

/**
 * How long a `running` row may go without a lease refresh before a delivery
 * that finds no coordinator metadata treats the run as dead. A live step
 * refreshes the lease every 90s (see `touchRunning`).
 *
 * This is NOT the gateway's inactivity window and does not track it: the
 * gateway judges silence in the *event stream* (30 min, see
 * `INACTIVITY_WATCHDOG_TIMEOUT`), while this judges the outright absence of the
 * coordinator metadata every step needs. Missing metadata is far stronger
 * evidence than a quiet stream, so this stays far shorter than that window.
 */
const ORPHANED_RUNNING_LEASE_MS = 10 * 60 * 1000;

/**
 * Settle a run that can never make progress again: its row still claims
 * `running`, but the coordinator metadata every step needs is gone.
 *
 * Returning 401 alone leaves the row `running` and the assistant placeholder
 * loading forever: the stale-operation reaper skips runs without coordinator
 * state, and the gateway watchdog may never have armed or may already have
 * fired. The metadata read also returns null on a Redis error, so the claim is
 * the same lease CAS the reaper uses (`settleStaleRunning`) — a heartbeat that
 * lands first wins and the run is left alone.
 */
async function settleOrphanedRunningOperation(
  operationId: string,
  dbRow: Awaited<ReturnType<typeof getOperationRowDiagnostic>>,
): Promise<void> {
  if (dbRow.status !== 'running') return;

  try {
    const serverDB = await getServerDB();
    const [owner] = await serverDB
      .select({ userId: agentOperations.userId, workspaceId: agentOperations.workspaceId })
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId))
      .limit(1);
    if (!owner) return;

    const claimed = await new AgentOperationModel(
      serverDB,
      owner.userId,
      owner.workspaceId ?? undefined,
    ).settleStaleRunning(operationId, new Date(Date.now() - ORPHANED_RUNNING_LEASE_MS));
    if (!claimed) return;

    // The claim already moved the row to `abandoned`; tell the lifecycle so it
    // persists onto that status instead of refusing it as a conflicting owner.
    const result = await new AbandonOperationService(serverDB).finalizeAbandoned(
      operationId,
      'operation_metadata_missing',
      { settledAsAbandoned: true },
    );
    // State and metadata are separate Redis keys, so a sub-agent child can
    // still reach the with-state branch here; its parent needs the resume.
    if (result.subAgentResume) {
      await resumeAbandonedParent(serverDB, operationId, result.subAgentResume);
    }
    console.warn(
      JSON.stringify({ event: 'agent.run_step.orphaned_operation_settled', operationId, result }),
    );
  } catch (error) {
    console.error('[run-step] failed to settle orphaned operation %s: %O', operationId, error);
  }
}

/**
 * Execute a single agent step. Invoked by QStash with the body
 * `{ operationId, stepIndex, context, humanInput?, approvedToolCall?, ... }`.
 *
 * Auth: `qstashAuth` on the route — QStash signature required.
 *
 * The step outlives its request. A proxy in front of the server can cut a
 * response that sends no bytes for a while (CloudFront and Cloudflare do at
 * about 120s), long before a step is done, and nothing here stops when that
 * happens. So the step is not tied to the connection either: it is held until
 * it settles, and a server draining for shutdown waits for it instead of
 * exiting under it once the cut connection no longer counts as open. The
 * queue's redelivery of the cut request is absorbed by the step lock while
 * this run is alive, and resumes the operation if it did not survive.
 */
export function runStep(c: Context): Promise<Response> {
  // Logs the delivery (`agent.delivery`): queue lag, retries, outcome, its steps.
  const execution = runInAgentDelivery(() => executeRunStep(c));
  holdUntilSettled(execution);
  return execution;
}

async function executeRunStep(c: Context): Promise<Response> {
  const startTime = Date.now();

  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const externalRetryCount = Number(c.req.header('upstash-retried') ?? 0) || 0;

  try {
    // QStash nests resume/intervention fields under `body.payload` (see
    // QStashQueueServiceImpl.scheduleMessage), while `operationId`/`stepIndex`/
    // `context` stay at the top level. Merge so both shapes work — without this
    // the QStash path reads `resumeAsyncTool`/`approvedToolCall`/… as undefined
    // and never resumes a parked op. (The local queue spreads payload itself.)
    const {
      operationId,
      stepIndex = 0,
      context,
      humanInput,
      approvedToolCall,
      rejectionReason,
      rejectAndContinue,
      resumeAsyncTool,
      finishAfterAsyncTool,
      groupMemberTimeout,
      subAgentTimeout,
      toolMessageId,
      verifyAsyncToolBarrier,
      asyncToolVerifyAttempt,
      resumeClientLlm,
      clientLlmWaitExpired,
      lockRetryAttempt,
    } = { ...body, ...body.payload };

    if (!operationId) {
      return c.json({ error: 'operationId is required' }, 400);
    }

    log(`[${operationId}] Starting step ${stepIndex}`);
    noteAgentDelivery({
      delayMs: typeof body.delayMs === 'number' ? body.delayMs : undefined,
      enqueuedAt: typeof body.timestamp === 'number' ? body.timestamp : undefined,
      lockRetryAttempt: typeof lockRetryAttempt === 'number' ? lockRetryAttempt : undefined,
      messageId: getQStashMessageId(c),
      operationId,
      retried: externalRetryCount,
      stepIndex,
    });

    // Ride the always-exercised step path to run the stale-operation sweep, at
    // most once a minute cluster-wide. The sweep's only other entry point is a
    // cron this deployment does not schedule, so without this a run
    // whose next step never dispatched is left to the gateway's destructive
    // inactivity watchdog. Fire-and-forget: it is background repair and must
    // not add latency to, or fail, this delivery.
    scheduleOpportunisticStaleSweep();
    // Same for verification rounds stranded in `verifying`: their sweep route
    // expects a QStash Schedule no deployment registers.
    scheduleOpportunisticVerifySweep();
    // And for runs parked on a question nobody answers, which nothing else ends.
    scheduleOpportunisticInterventionExpirySweep();
    scheduleInboundWebhookSweep();

    // Get userId from operation metadata stored in Redis
    const coordinator = new AgentRuntimeCoordinator();
    const metadata = await coordinator.getOperationMetadata(operationId);

    if (!metadata?.userId) {
      const dbRow = await getOperationRowDiagnostic(operationId);
      const diagnostic = {
        dbRow,
        event: 'agent.run_step.missing_operation_metadata',
        metadataHasUserId: Boolean(metadata?.userId),
        metadataPresent: Boolean(metadata),
        operationId,
        qstashMessageId: getQStashMessageId(c),
        stepIndex,
        upstashRetried: c.req.header('upstash-retried') ?? null,
      };

      log(`[${operationId}] Invalid operation or no userId found: %O`, diagnostic);
      console.warn(JSON.stringify(diagnostic));

      await settleOrphanedRunningOperation(operationId, dbRow);
      return c.json({ error: 'Invalid operation or unauthorized' }, 401);
    }

    const serverDB = await getServerDB();
    // Step through AiAgentService so the runtime keeps its `execSubAgent`
    // fork callback (needed by `lobe-agent.callSubAgent`). In QStash mode every
    // step is a fresh HTTP request, and a bare AgentRuntimeService would lose the
    // in-process callback → SUB_AGENT_UNAVAILABLE.
    //
    // Thread the operation's workspace through so the runtime's models stay
    // workspace-scoped. Without it the worker is personal-scoped and the
    // parent-message lookup misses workspace-scoped rows → ConversationParentMissing.
    // Opt into agent-share visitor rows only when this op is a shared-agent
    // visitor run — signalled by `streamOwnerUserId` (set on the operation
    // metadata when the visitor owns the stream but the run executes as the
    // creator `userId`). Ordinary creator runs keep the default exclusion.
    const includeShareVisitor = Boolean(metadata.streamOwnerUserId);
    const aiAgentService = new AiAgentService(serverDB, metadata.userId, {
      includeShareVisitor,
      workspaceId: metadata.workspaceId,
    });

    // ===== Inline step loop =====
    // Keep stepping inside this invocation for as long as the operation has a
    // next step ready and the deadline allows, instead of paying a queue
    // round-trip per step. One lock owner spans the whole loop: the operation
    // lock is re-entrant for its owner, so a redelivery from the queue still
    // loses the race the same way it does for a single step.

    const stepLockOwner = aiAgentService.createOperationLockOwner(operationId);
    let pendingContinuation: AgentStepContinuation | undefined;
    let currentStepIndex = stepIndex;
    let inlinedSteps = 0;
    let result!: AgentExecutionResult;
    // True once this invocation has an envelope to account for: either it
    // resumed from one, or a step handed back a continuation (which parks one).
    let touchedEnvelope = false;

    // Only a plain "run the next step" delivery may be redirected to a parked
    // envelope. Anything carrying its own purpose — an approval, a resume, a
    // watchdog probe — has to run as itself: redirecting it would drop that
    // payload and silently turn it into an ordinary step. The group-member
    // timeout is the sharp edge, because it is always scheduled at stepIndex 0
    // on the member operation, so any envelope at all would swallow it and take
    // the running loop's recovery pointer down with it.
    const isPlainStepDelivery =
      humanInput === undefined &&
      approvedToolCall === undefined &&
      rejectionReason === undefined &&
      toolMessageId === undefined &&
      !rejectAndContinue &&
      !resumeAsyncTool &&
      !finishAfterAsyncTool &&
      !verifyAsyncToolBarrier &&
      !resumeClientLlm &&
      !clientLlmWaitExpired &&
      !groupMemberTimeout &&
      !subAgentTimeout;

    // A previous invocation may have died part-way through its own inline loop.
    // It parks the envelope for each step before running it, so an envelope
    // ahead of the delivered index means exactly that: resume from there. Going
    // ahead with the delivered index instead would hit the `stepCount >
    // stepIndex` stale-delivery guard, get ACKed, and strand the operation with
    // nothing queued behind it.
    const parked = isPlainStepDelivery
      ? await coordinator.loadInlineResume<AgentStepContinuation>(operationId)
      : null;
    const resumeFrom = parked && parked.stepIndex > stepIndex ? parked : undefined;
    if (resumeFrom) {
      log(
        `[${operationId}] Delivered step ${stepIndex} is behind a parked inline step ${resumeFrom.stepIndex}; resuming there`,
      );
      currentStepIndex = resumeFrom.stepIndex;
      touchedEnvelope = true;
      noteAgentDelivery({ operationId, resumedAt: resumeFrom.stepIndex, stepIndex });
    }

    try {
      // Work a step defers with `after()` (budget settlement, trace flushes,
      // telemetry) normally waits for the HTTP response. One invocation now
      // spans many steps, so every earlier step's budget hold would stay
      // reserved until the loop ends and squeeze the next reservation. Scoping
      // it to the loop starts that work immediately and lets each boundary wait
      // for it, which is how it behaved when every step was its own request.
      // Long waits inside a step (a relayed LLM attempt) size themselves to
      // what is left of this invocation.
      await runWithInvocationDeadline(startTime + STEP_INVOCATION_MAX_DURATION_MS, () =>
        runStepLoop(async () => {
          // The first iteration carries this delivery's one-shot payload (human
          // input, approvals, resume flags). Later iterations are plain steps, so
          // they must not replay any of it, and neither must a resumed run — it
          // stands in for a later iteration of a dead loop, not for the original
          // message.
          //
          // `externalRetryCount` is the exception, because it describes this
          // delivery rather than the step's payload. A parked approval whose Review
          // failed to persist is only replayed when the count is nonzero, so
          // dropping it here would leave that approval permanently unavailable.
          const messageRowCache = new MessageRowCache();
          result = resumeFrom
            ? await aiAgentService.executeStep({
                context: resumeFrom.context,
                externalRetryCount,
                inlineContinuation: true,
                messageRowCache,
                operationId,
                retainStepLock: true,
                stepIndex: resumeFrom.stepIndex,
                stepLockOwner,
              })
            : await aiAgentService.executeStep({
                approvedToolCall,
                asyncToolVerifyAttempt,
                clientLlmWaitExpired,
                context,
                externalRetryCount,
                finishAfterAsyncTool,
                groupMemberTimeout,
                humanInput,
                inlineContinuation: true,
                lockRetryAttempt,
                messageRowCache,
                operationId,
                rejectAndContinue,
                rejectionReason,
                resumeAsyncTool,
                resumeClientLlm,
                retainStepLock: true,
                stepIndex,
                stepLockOwner,
                subAgentTimeout,
                toolMessageId,
                verifyAsyncToolBarrier,
              });
          pendingContinuation = result.continuation;
          touchedEnvelope ||= Boolean(pendingContinuation);

          while (pendingContinuation) {
            // Let the previous step's deferred work finish first. Its budget
            // hold is released there, and the next step reserves again.
            const flushStartedAt = performance.now();
            const settled = await flushScheduledWork({ timeoutMs: STEP_BOUNDARY_FLUSH_TIMEOUT_MS });
            noteDeliveryBoundaryWait(performance.now() - flushStartedAt);
            if (!settled) {
              // The deferred work cannot be told apart, so a slow telemetry call
              // and a slow budget settlement look the same. Reserving again on
              // top of an unreleased hold is exactly the false "over budget"
              // this wait exists to prevent, so stop inlining and hand the step
              // to the queue, the way it ran before steps were inlined.
              log(
                `[${operationId}] Deferred work still running after ${STEP_BOUNDARY_FLUSH_TIMEOUT_MS}ms, handing step ${pendingContinuation.stepIndex} back to the queue`,
              );
              noteDeliveryRequeue('boundary-flush-timeout', pendingContinuation.stepIndex);
              break;
            }

            const elapsed = Date.now() - startTime;
            if (elapsed >= INLINE_STEP_START_DEADLINE_MS) {
              log(
                `[${operationId}] Inline budget spent after ${inlinedSteps} extra step(s) (${elapsed}ms), handing step ${pendingContinuation.stepIndex} back to the queue`,
              );
              noteDeliveryRequeue('deadline', pendingContinuation.stepIndex);
              break;
            }

            const next = pendingContinuation;
            pendingContinuation = undefined;
            currentStepIndex = next.stepIndex;

            result = await aiAgentService.executeStep({
              context: next.context,
              // The previous step's message patch, which this step's entry read
              // completes. It never leaves this invocation.
              deferredMessagePatch: result.deferredMessagePatch,
              inlineContinuation: true,
              messageRowCache,
              operationId,
              ownsStepLock: true,
              retainStepLock: true,
              stepIndex: next.stepIndex,
              stepLockOwner,
            });
            inlinedSteps += 1;
            pendingContinuation = result.continuation;
            touchedEnvelope ||= Boolean(pendingContinuation);

            // A lock conflict mid-loop means another worker took over this
            // operation. Stop rather than fight it — that worker owns the rest.
            if (result.locked) break;
          }

          // Whatever is still pending goes back to the queue so the operation
          // resumes in a fresh invocation.
          if (pendingContinuation) {
            await aiAgentService.scheduleContinuation(
              pendingContinuation,
              result.deferredMessagePatch,
            );
            result = { ...result, nextStepScheduled: true };
            pendingContinuation = undefined;
          }

          // Drop the envelope once this invocation is done with it: either the queue
          // owns the next step again, or the operation stopped. Leaving it behind
          // would let a late redelivery re-run a step someone else already owns.
          // Skipped when nothing was ever parked, to keep the flag-off path free of
          // an extra Redis round-trip.
          //
          // Scoped to our lock owner, because "done with it" is only true while we
          // still hold the operation. A delivery that read an envelope and then lost
          // the lock race must not delete the newer one the live worker parked.
          if (touchedEnvelope) {
            await coordinator.clearInlineResume(operationId, stepLockOwner);
          }
        }),
      );
    } finally {
      // Owner-scoped, so this is a no-op when the first step never claimed the
      // lock (a conflicting delivery, a terminal operation, a watchdog probe).
      await aiAgentService.releaseOperationLock(operationId, stepLockOwner);
    }

    // A non-stale lock conflict means another delivery is still executing this
    // operation. Once the inline loop has run steps of its own the delivery has
    // already done real work and the conflict just means another worker picked
    // up the rest, so report success instead of asking for a redelivery that the
    // stale-step guard would drop anyway.
    if (result.locked && inlinedSteps === 0) {
      // The runtime already re-queued this step on its own backoff, which can
      // outlast a step that holds the lock for minutes. ACK so QStash doesn't
      // retry on top of that and dead-letter the delivery once its (much
      // shorter) retry budget runs out.
      if (result.lockRescheduled) {
        log(`[${operationId}] Step ${stepIndex} locked by another instance, re-queued`);
        return c.json({
          locked: true,
          nextStepScheduled: true,
          operationId,
          stepIndex,
          success: true,
        });
      }

      // Backoff exhausted (or re-queueing failed) — fall back to a retryable
      // response so the delivery still gets whatever retries the queue offers.
      log(`[${operationId}] Step ${stepIndex} locked by another instance, returning 429`);
      return c.json(
        { error: 'Step is currently being executed, retry later', operationId, stepIndex },
        429,
        { 'Retry-After': '37' },
      );
    }

    const executionTime = Date.now() - startTime;

    const responseData = {
      completed: result.state.status === 'done',
      error: result.state.status === 'error' ? result.state.error : undefined,
      executionTime,
      inlinedSteps,
      nextStepIndex: result.nextStepScheduled ? currentStepIndex + 1 : undefined,
      nextStepScheduled: result.nextStepScheduled,
      operationId,
      pendingApproval: result.state.pendingToolsCalling,
      pendingPrompt: result.state.pendingHumanPrompt,
      pendingSelect: result.state.pendingHumanSelect,
      status: result.state.status,
      stepIndex: currentStepIndex,
      success: result.success,
      totalCost: result.state.cost?.total || 0,
      totalSteps: getLlmCallCount(result.state),
      waitingForHuman: result.state.status === 'waiting_for_human',
    };

    log(
      `[${operationId}] Steps ${stepIndex}..${currentStepIndex} completed (${executionTime}ms, ${inlinedSteps} inlined, status: ${result.state.status})`,
    );

    return c.json(responseData);
  } catch (error: any) {
    const executionTime = Date.now() - startTime;
    console.error('Error in execution: %O', error);

    return c.json(
      {
        error: error.message,
        executionTime,
        operationId: body?.operationId,
        stepIndex: body?.stepIndex || 0,
      },
      500,
    );
  }
}

/**
 * Health check for the agent execution path.
 */
export function runStepHealth(c: Context): Response {
  return c.json({
    healthy: true,
    message: 'Agent execution service is running',
    timestamp: new Date().toISOString(),
  });
}
