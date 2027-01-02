import { randomUUID } from 'node:crypto';

import { TRACING_SCENARIOS } from '@lobechat/const';
import type { TracingOptions } from '@lobechat/llm-generation-tracing';
import {
  chainGenerateBrief,
  chainJudgeBriefEmit,
  chainTaskTopicHandoff,
  GENERATE_BRIEF_PROMPT_VERSION,
  GENERATE_BRIEF_SCHEMA,
  GENERATE_BRIEF_SCHEMA_NAME,
  JUDGE_BRIEF_EMIT_PROMPT_VERSION,
  JUDGE_BRIEF_EMIT_SCHEMA,
  JUDGE_BRIEF_EMIT_SCHEMA_NAME,
  TASK_TOPIC_HANDOFF_PROMPT_VERSION,
  TASK_TOPIC_HANDOFF_SCHEMA,
  TASK_TOPIC_HANDOFF_SCHEMA_NAME,
} from '@lobechat/prompts';
import type {
  BriefArtifacts,
  BriefDecision,
  TaskAutomationPauseCause,
  TaskItem,
  TaskLifecycleAudit,
  TaskRunTrigger,
  TaskSchedulerContext,
  TaskTopicHandoff,
} from '@lobechat/types';
import {
  DEFAULT_BRIEF_ACTIONS,
  readScheduleNotifyOnSuccess,
  readTaskChannelDelivery,
  RequestTrigger,
  TASK_AUTOMATION_FAILURE_FUSE,
  TASK_RUN_SKIPPED_STATUS,
} from '@lobechat/types';
import debug from 'debug';

import {
  notifyScheduledTaskCompleted,
  notifyScheduledTaskFailed,
} from '@/business/server/task/notifyScheduledTaskResult';
import { notifyTaskRunFailed } from '@/business/server/task/notifyTaskRunFailed';
import { onTaskRunCompleted } from '@/business/server/task/onTaskRunCompleted';
import { BriefModel } from '@/database/models/brief';
import { GoalModel } from '@/database/models/goal';
import { MessageModel } from '@/database/models/message';
import { TaskModel } from '@/database/models/task';
import { TaskTopicModel } from '@/database/models/taskTopic';
import { TopicModel } from '@/database/models/topic';
import { VerifyRunModel } from '@/database/models/verifyRun';
import type { LobeChatDatabase } from '@/database/type';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { taskRunSettleReason } from '@/server/services/agentRuntime/completionReason';
import { briefSurfaceMetadata, findRunBriefSurface } from '@/server/services/brief/surface';
import { resolveFailedRunStatus } from '@/server/services/goal/recoveryPolicy';
import { getLLMGenerationTracingService } from '@/server/services/llmGenerationTracing';
import { SystemAgentService } from '@/server/services/systemAgent';
import { postTaskRunToChannel } from '@/server/services/task/channelDelivery';
import { TaskResultBridgeService } from '@/server/services/taskResultBridge';
import { createTaskSchedulerModule } from '@/server/services/taskScheduler';
import { sanitizeNullBytes } from '@/utils/sanitizeNullBytes';

import { cancelOnOwnRunEnd, hasRequest } from './ownRunRequests';
import { resolveAutomationPauseCause } from './pauseCause';
import { RUN_REPORT_LOOKBACK, selectEarlierRunReport } from './runReport';
import { scheduleCapReached } from './scheduleCap';
import {
  getBriefMode,
  isTrivialAssistantContent,
  selectBriefPriority,
  selectBriefType,
  shouldEmitTopicBrief,
} from './synthesize';

const log = debug('task-lifecycle');

const TERMINAL_STATUSES = new Set(['canceled', 'completed', 'failed']);
const isTerminal = (status: string) => TERMINAL_STATUSES.has(status);

// Hardcoded for now; move to task.config later if it needs to be tunable per-task.
const AUTOMATION_FAILURE_FUSE = TASK_AUTOMATION_FAILURE_FUSE;

export interface TopicCompleteParams {
  /** Normalized error category (e.g. `quota`) of a failed run, read with `errorCode`
   *  to tell apart refusals that share one type. */
  errorCategory?: string;
  /** Structured terminal error type (e.g. `InsufficientBudgetForModel`) from the
   *  completion lifecycle event, forwarded to the failure notification. */
  errorCode?: string;
  errorMessage?: string;
  lastAssistantContent?: string;
  operationId: string;
  reason: string; // 'done' | 'error' | 'interrupted' | ...
  // What triggered the run. Manual "run now" failures are ad-hoc and must not
  // change an automation task's scheduling state. Undefined is
  // treated as 'manual' for backward compatibility with older callers.
  runTrigger?: TaskRunTrigger;
  taskId: string;
  taskIdentifier: string;
  topicId?: string;
}

/**
 * TaskLifecycleService handles task state transitions triggered by topic completion.
 * Used by both local onComplete hooks and production webhook callbacks.
 */
export class TaskLifecycleService {
  private briefModel: BriefModel;
  private db: LobeChatDatabase;
  private messageModel: MessageModel;
  private systemAgentService: SystemAgentService;
  readonly taskModel: TaskModel;
  private taskTopicModel: TaskTopicModel;
  private topicModel: TopicModel;
  readonly userId: string;

  readonly workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.taskModel = new TaskModel(db, userId, workspaceId);
    this.taskTopicModel = new TaskTopicModel(db, userId, workspaceId);
    this.briefModel = new BriefModel(db, userId, workspaceId);
    this.messageModel = new MessageModel(db, userId, workspaceId);
    this.topicModel = new TopicModel(db, userId, workspaceId);
    this.systemAgentService = new SystemAgentService(db, userId, workspaceId);
  }

  /**
   * Handle topic completion — the core lifecycle method.
   *
   * Flow: updateHeartbeat → updateTopicStatus → handoff → review → checkpoint
   */
  async onTopicComplete(params: TopicCompleteParams): Promise<void> {
    const {
      taskId,
      taskIdentifier,
      topicId,
      lastAssistantContent,
      errorMessage,
      errorCode,
      errorCategory,
    } = params;
    // Local hooks and the orphan sweep call in directly, so normalize here too:
    // a capped run delivered, and only `done` settles it as such.
    const reason = taskRunSettleReason(params.reason);

    log('onTopicComplete: task=%s topic=%s reason=%s', taskIdentifier, topicId, reason);

    // A run a follow-up in the same conversation superseded no longer owns the
    // Task: the follow-up took its run row over and settles it when it ends. A
    // late report from the old run (its success arriving after the interrupt,
    // or an error from tearing it down) must not settle the row or move the Task
    // under the run that is still going.
    if (topicId && (await this.isSupersededReport(topicId, params.operationId))) {
      log(
        'onTopicComplete: op=%s was superseded on topic=%s — ignoring its %s',
        params.operationId,
        topicId,
        reason,
      );
      return;
    }

    await this.taskModel.updateHeartbeat(taskId);

    const currentTask = await this.taskModel.findById(taskId);

    // Whether a confirmed verify plan owns this run's delivery acceptance. Set in
    // the 'done' branch; gates both the pause-for-review skip and (below) the
    // creator callback — for verify-bound runs the callback is deferred to the
    // verify settle path (driveTaskFromVerify) so the creator never consumes an
    // output before verify has accepted it.
    let verifyBound = false;

    if (reason === 'done') {
      // An automation tick whose agent reported it had nothing to do settles as
      // `skipped`: it still parks the task for its next tick like any clean
      // finish, but stays quiet — no brief, no success notification, no Channel
      // post — and is not charged to the schedule's `maxExecutions`.
      const skipped =
        !!currentTask?.automationMode && hasRequest(currentTask, params.operationId, 'skip');

      // 1. Update topic status
      if (
        topicId &&
        !(await this.settleRunRow(
          taskId,
          topicId,
          params.operationId,
          skipped ? TASK_RUN_SKIPPED_STATUS : 'completed',
        ))
      )
        return;

      // 1b. The run asked to cancel its own task: cancel now, skip the delivery steps.
      if (await cancelOnOwnRunEnd(this, currentTask, params.operationId)) return;

      // 2. Generate handoff summary + topic title (best-effort LLM synthesis).
      //    It also says which output the run delivered: its earlier report when
      //    the last message is only a trailing remark after it.
      let runOutput = lastAssistantContent;
      if (topicId && lastAssistantContent) {
        runOutput =
          (await this.generateHandoff(
            taskId,
            taskIdentifier,
            topicId,
            lastAssistantContent,
            currentTask,
          )) ?? lastAssistantContent;
      }

      // 2b. Persist the run's output as the run card's result.
      //     Done independently of (and after) generateHandoff via a jsonb_set
      //     patch, so `handoff.content` is written even when the summary LLM in
      //     step 2 throws — otherwise a completed run would show no result.
      if (topicId && runOutput) {
        try {
          await this.taskTopicModel.updateHandoffContent(taskId, topicId, runOutput);
        } catch (e) {
          console.warn('[TaskLifecycle] persisting run last message failed:', e);
        }
      }

      // 3. Delivery acceptance now runs through Verify: the verify
      //    run settles asynchronously (agent verifier) and drives the task to its
      //    terminal state via `driveTaskFromVerify`. The legacy eval-rubric
      //    auto-review is removed; this branch only lets the task go on to the
      //    brief + post-tick transition, and the verify-bound check below makes it
      //    "let go" so verify owns the completion decision.

      // 4. Synthesize a programmatic brief for the user (auto mode only).
      //    The agent-driven `createBrief` tool path stays the default until
      //    the GrowthBook flag flips. See for the rollout plan.
      //
      //    Goal Task rounds are deliberately silent. The coordinator can run
      //    many attempts on one Task before it converges, and a card per round
      //    buries the one moment that actually needs the user — the decision
      //    gate the coordinator opens when the attempt budget runs out.
      const isGoalLoopRound =
        !!currentTask &&
        !!(await new GoalModel(this.db, this.userId, this.workspaceId).findByGraphTask(
          currentTask.id,
        ));
      //
      //    A task that posts its results to a Channel writes its brief after the
      //    post (step 8) instead: a run whose answer landed there needs no inbox
      //    copy, and one the Channel refused falls back to the brief.
      const synthesizesBrief =
        !skipped &&
        !isGoalLoopRound &&
        getBriefMode(currentTask) === 'auto' &&
        !!currentTask &&
        !!topicId &&
        !!lastAssistantContent;
      const briefAfterChannelPost =
        synthesizesBrief && !!readTaskChannelDelivery(currentTask?.config);
      if (synthesizesBrief && !briefAfterChannelPost) {
        await this.synthesizeTopicBrief(
          taskId,
          taskIdentifier,
          topicId!,
          lastAssistantContent!,
          reason,
          currentTask!,
          { operationId: params.operationId },
        );
      }

      // A follow-up may have reopened this run while the handoff and brief
      // above were being written (the row was settled, so it reopens rather
      // than takes over). The Task is then the follow-up's to settle: moving it
      // now would pause or complete it under a run that is still going.
      if (topicId && (await this.isSupersededReport(topicId, params.operationId))) {
        log(
          'onTopicComplete: op=%s was followed up on topic=%s mid-settle — leaving the Task to it',
          params.operationId,
          topicId,
        );
        return;
      }

      // 5. Default post-tick transition.
      //    - Automation task whose own tick requested completion (the
      //      instruction's end condition was verified as met) → 'completed',
      //      retiring the loop now that the run has finished cleanly.
      //    - Schedule-mode task that just consumed its final allowed run
      //      (count ≥ maxExecutions) → park at 'completed' so the UI reflects
      //      the cap immediately. Without this, a daily cron with
      //      maxExecutions=1 would advertise itself as 'scheduled' for
      //      another 24h before the pre-tick check in runScheduleTick
      //      noticed.
      //    - Other automation tasks (heartbeat, schedule under cap) loop
      //      running ↔ scheduled, so a successful tick parks them at
      //      'scheduled' to wait for the next tick. They never auto-pause
      //      on success — only `reason === 'error'` below puts them in
      //      'paused' for human attention.
      //    - Goal-owned root tasks complete immediately. The Goal coordinator
      //      owns the broader delivery decision and cannot consume a task that
      //      merely stays running after its topic has already finished.
      //    - Subtasks complete immediately. Their parent owns the broader
      //      delivery decision, so pausing every successful child for a second
      //      user review stalls an otherwise autonomous task graph. Completing
      //      the child also unlocks its downstream siblings.
      //    - Root non-automation tasks keep the legacy "pause for user review"
      //      behavior: their result is the user-facing delivery boundary.
      // "Let go" for verify-bound runs: when a confirmed verify plan exists for
      // this op, delivery acceptance is decided asynchronously by Verify
      // (driveTaskFromVerify completes / pauses the task on settle), so we must
      // NOT pause-for-review here — the task stays running until verify settles.
      // Best-effort: a verify-read failure must never break the task lifecycle.
      try {
        const verifyRun = await new VerifyRunModel(
          this.db,
          this.userId,
          this.workspaceId,
        ).findByOperation(params.operationId);
        verifyBound = Boolean(verifyRun?.planConfirmedAt);
      } catch (error) {
        log('verify-bound check failed for op=%s (non-fatal): %O', params.operationId, error);
      }

      if (currentTask) {
        const completionRequestedByCurrentOperation = hasRequest(currentTask, params.operationId);

        if (currentTask.automationMode && completionRequestedByCurrentOperation) {
          log('automation task=%s retired by its own tick — end condition met', taskIdentifier);
          await this.completeTask(currentTask);
        } else if (
          currentTask.automationMode === 'schedule' &&
          (await scheduleCapReached(this.taskTopicModel, currentTask))
        ) {
          log('cap reached for task=%s — marking completed post-tick', taskIdentifier);
          await this.taskModel.updateStatus(taskId, 'completed', { completedAt: new Date() });
        } else if (currentTask.automationMode) {
          // A successful tick parks the automation task back at its resting
          // 'scheduled' state and clears the live error column. Before clearing
          // it, stamp a durable recovery marker + reset the failure fuse so the
          // recovery is auditable and a later query can still tell the task once
          // failed — the live `error` alone would silently self-heal.
          await this.recordAutomationRecovery(currentTask);
          await this.taskModel.updateStatus(taskId, 'scheduled', { error: null });
        } else if (!verifyBound && completionRequestedByCurrentOperation) {
          // The request is consumed with the status write: a rejected acceptance
          // delivery can withdraw it while the handoff / brief above runs, and
          // then the run ends as an undelivered one, paused for review.
          const completed = await this.completeTask(currentTask, params.operationId);
          if (!completed)
            await this.taskModel.updateStatusIfCurrent(taskId, 'running', 'paused', {
              error: null,
            });
        } else if (!verifyBound && params.runTrigger === 'goal' && !currentTask.parentTaskId) {
          await this.taskModel.updateStatusIfCurrent(taskId, 'running', 'completed', {
            completedAt: new Date(),
            error: null,
          });
        } else if (!verifyBound && currentTask.parentTaskId) {
          const checkpoint = this.taskModel.getCheckpointConfig(currentTask);
          if (checkpoint.topic?.after) {
            await this.taskModel.updateStatusIfCurrent(taskId, 'running', 'paused', {
              error: null,
            });
          } else {
            await this.completeTask(currentTask);
          }
        } else if (!verifyBound && this.taskModel.shouldPauseOnTopicComplete(currentTask)) {
          await this.taskModel.updateStatus(taskId, 'paused', { error: null });
        }
      }

      // 6. Recall the user when a scheduled tick lands: fire-and-forget through
      //    the `@/business` slot (default impl is a no-op; a notification
      //    failure must never affect the task lifecycle). Only genuine
      //    scheduled ticks notify — manual "run now" runs and high-frequency
      //    heartbeat ticks stay silent to avoid flooding the inbox. A skipped
      //    tick has nothing to report, and the task can mute success
      //    notifications altogether (`config.schedule.notifyOnSuccess: false`);
      //    a task that posts its results to a Channel defaults to muted
      //    (`readScheduleNotifyOnSuccess`); failures still notify either way
      //    (the error branch below).
      if (
        currentTask?.automationMode === 'schedule' &&
        params.runTrigger === 'schedule' &&
        !skipped &&
        readScheduleNotifyOnSuccess(currentTask.config)
      ) {
        void notifyScheduledTaskCompleted({
          agentId: currentTask.assigneeAgentId ?? undefined,
          lastAssistantContent,
          operationId: params.operationId,
          taskId,
          taskIdentifier,
          taskName: currentTask.name ?? undefined,
          topicId,
          userId: this.userId,
          workspaceId: this.workspaceId,
        }).catch((error) =>
          log(
            'scheduled-task success notification failed for task=%s (non-fatal): %O',
            taskIdentifier,
            error,
          ),
        );
      }

      // 7. Run-completed follow-up through the `@/business` slot (default impl
      //    is a no-op), after the post-run transition above. Awaited so it
      //    finishes inside this callback, which in production is a queued
      //    workflow request; a failure is logged and never fails the lifecycle.
      try {
        await onTaskRunCompleted({
          agentId: currentTask?.assigneeAgentId ?? undefined,
          lastAssistantContent,
          operationId: params.operationId,
          taskId,
          taskIdentifier,
          topicId,
          userId: this.userId,
          workspaceId: this.workspaceId,
        });
      } catch (error) {
        console.error(
          '[TaskLifecycle] run-completed follow-up failed for task=%s (non-fatal):',
          taskIdentifier,
          error,
        );
      }

      // 8. A task with a Channel delivery posts the run's answer (text and cards) there as its
      //    Agent's message, once per run. A Channel that refuses the post skips only this run.
      //    A verify-bound run posts only once Verify accepts it (driveTaskFromVerify), so the
      //    Channel never reads an output a later verdict rejects. A skipped tick
      //    has no answer to post.
      let channelPost: Awaited<ReturnType<typeof postTaskRunToChannel>> | undefined;
      if (currentTask && !verifyBound && !skipped)
        channelPost = await postTaskRunToChannel(this.db, {
          operationId: params.operationId,
          scope: { userId: this.userId, workspaceId: this.workspaceId },
          task: currentTask,
        }).catch((error) => {
          console.error(
            '[TaskLifecycle] Channel delivery failed for task=%s (non-fatal):',
            taskIdentifier,
            error,
          );
          return undefined;
        });

      // 9. The brief step 4 left for after the Channel post. Skipped only when the
      //    Channel has the run's answer (`posted`) or the run chose to say nothing
      //    (`silent`); a refused or failed post, and a verify-bound run whose post
      //    waits on Verify, still brief in the inbox.
      if (briefAfterChannelPost)
        await this.synthesizeTopicBrief(
          taskId,
          taskIdentifier,
          topicId!,
          lastAssistantContent!,
          reason,
          currentTask!,
          {
            operationId: params.operationId,
            reachedChannel: channelPost === 'posted' || channelPost === 'silent',
          },
        );
    } else if (reason === 'error') {
      if (
        topicId &&
        !(await this.settleRunRow(
          taskId,
          topicId,
          params.operationId,
          resolveFailedRunStatus(errorMessage),
        ))
      )
        return;
      // A cancel the run asked for still applies when the run then fails.
      if (await cancelOnOwnRunEnd(this, currentTask, params.operationId)) return;

      const errorText = errorMessage || 'Unknown error';

      const runTrigger = params.runTrigger ?? 'manual';
      const isAutomationTick = runTrigger === 'schedule' || runTrigger === 'heartbeat';

      // Captured by the schedule sub-branch below for the failure notification:
      // how deep into the fuse this failure is, and whether it blew the fuse
      // and auto-paused the task.
      let scheduleConsecutiveFailures: number | undefined;
      let pausedByFuse = false;
      // A failure only the account owner can clear (no usage left, a paid-only
      // model) — named in the notification and kept on a fuse pause so the
      // task says why it stopped and what to do.
      const failureCause = resolveAutomationPauseCause({ errorCategory, errorCode });

      if (!currentTask) {
        // Task vanished mid-run — nothing to transition.
      } else if (!currentTask.automationMode) {
        // Ad-hoc / dependency task: pause for user attention (legacy behavior).
        await this.recordAutomationError(currentTask, errorText, runTrigger);
        await this.taskModel.updateStatus(taskId, 'paused', { error: errorText });
      } else if (!isAutomationTick) {
        // a manual "run now" of an automation task failed. This is
        // an ad-hoc debug/backfill run — its failure is NOT a health signal for
        // the automation. Restore the resting 'scheduled' state (the run had
        // flipped it to 'running') so the next scheduled tick still fires, and
        // record the error for visibility — but do NOT pause and do NOT touch
        // the consecutive-failure fuse (only automation ticks count).
        // A fuse-paused task stays paused with the latest cause: its counter
        // still sits at the fuse, so 'scheduled' would re-pause on the next tick.
        const fuseCount =
          (currentTask.context as { scheduler?: TaskSchedulerContext } | null)?.scheduler
            ?.consecutiveFailures ?? 0;
        const fuseHeld =
          currentTask.automationMode === 'schedule' && fuseCount >= AUTOMATION_FAILURE_FUSE;
        await this.recordAutomationError(
          currentTask,
          errorText,
          runTrigger,
          fuseHeld
            ? {
                consecutiveFailures: fuseCount,
                pauseCause: failureCause ?? null,
                pauseReason: `${fuseCount} consecutive scheduled-run failures`,
              }
            : undefined,
        );
        await this.taskModel.updateStatus(taskId, fuseHeld ? 'paused' : 'scheduled', {
          error: errorText,
        });
      } else if (currentTask.automationMode === 'schedule') {
        // a scheduled tick failed. A single transient error must not
        // permanently pause a recurring task. Count consecutive failures and
        // only pause once the fuse blows; otherwise keep the task 'scheduled' so
        // the next tick retries. (Heartbeat tasks are handled by
        // maybeRearmHeartbeat below, which owns their fuse + re-arm.)
        const ctx = (currentTask.context as { scheduler?: TaskSchedulerContext } | null) ?? {};
        const consecutiveFailures = (ctx.scheduler?.consecutiveFailures ?? 0) + 1;
        scheduleConsecutiveFailures = consecutiveFailures;

        if (consecutiveFailures >= AUTOMATION_FAILURE_FUSE) {
          pausedByFuse = true;
          log(
            'schedule fuse blown: task=%s consecutiveFailures=%d — pausing',
            taskIdentifier,
            consecutiveFailures,
          );
          await this.recordAutomationError(currentTask, errorText, runTrigger, {
            consecutiveFailures,
            pauseCause: failureCause ?? null,
            pauseReason: `${consecutiveFailures} consecutive scheduled-run failures`,
          });
          await this.taskModel.updateStatus(taskId, 'paused', { error: errorText });
        } else {
          log(
            'schedule error (retryable): task=%s consecutiveFailures=%d/%d',
            taskIdentifier,
            consecutiveFailures,
            AUTOMATION_FAILURE_FUSE,
          );
          await this.recordAutomationError(currentTask, errorText, runTrigger, {
            consecutiveFailures,
          });
          await this.taskModel.updateStatus(taskId, 'scheduled', { error: errorText });
        }
      } else {
        // Heartbeat tick failed: record the error and keep the resting
        // 'scheduled' state. maybeRearmHeartbeat (below) owns the consecutive-
        // failure fuse and the re-arm decision for heartbeat tasks — mirror its
        // fuse arithmetic here (it reads the same pre-increment context) so the
        // notification below can tell a fuse-stop from a transient failure.
        const ctx = (currentTask.context as { scheduler?: TaskSchedulerContext } | null) ?? {};
        scheduleConsecutiveFailures = (ctx.scheduler?.consecutiveFailures ?? 0) + 1;
        pausedByFuse = scheduleConsecutiveFailures >= AUTOMATION_FAILURE_FUSE;
        await this.recordAutomationError(currentTask, errorText, runTrigger);
        await this.taskModel.updateStatus(taskId, pausedByFuse ? 'paused' : 'scheduled', {
          error: errorText,
        });
      }

      // Tell the user the run failed through the notification center — failures
      // are not decisions, so they no longer mint a "Needs you" error brief.
      // Fire-and-forget through the `@/business` slots (default impls are
      // no-ops; a notification failure must never affect the task lifecycle).
      // Only the structured `errorCode` crosses the slot boundary; raw error
      // text stays on the task.
      //  - A Goal Task's failed run is the coordinator's to recover: it retries,
      //    reroutes or opens a decision gate, and that gate is what the person
      //    gets. Only runs the coordinator dispatched count: a manual rerun of a
      //    Task kept under a paused or finished goal has nobody recovering it.
      //  - Automation ticks report as automation health: heartbeat ticks can
      //    fire every few seconds, so they only notify at the fuse-stop moment;
      //    low-frequency scheduled ticks notify on every failure.
      //  - Everything else (manual runs, ad-hoc tasks) notifies once per run.
      const coordinatedByGoal = runTrigger === 'goal';
      if (coordinatedByGoal || !currentTask) {
        // The goal coordinator owns recovery and the user-facing decision; a
        // task deleted mid-run has no page left to link to.
      } else if (currentTask.automationMode && isAutomationTick) {
        if (runTrigger === 'schedule' || pausedByFuse) {
          // Spread from a variable so an override slot without `failureCause` still type-checks.
          const cause = { failureCause };
          void notifyScheduledTaskFailed({
            agentId: currentTask.assigneeAgentId ?? undefined,
            consecutiveFailures: scheduleConsecutiveFailures,
            errorCode,
            ...cause,
            operationId: params.operationId,
            paused: pausedByFuse,
            runTrigger: runTrigger === 'schedule' ? 'schedule' : 'heartbeat',
            taskId,
            taskIdentifier,
            taskName: currentTask.name ?? undefined,
            topicId,
            userId: this.userId,
            workspaceId: this.workspaceId,
          }).catch((error) =>
            log(
              'scheduled-task failure notification failed for task=%s (non-fatal): %O',
              taskIdentifier,
              error,
            ),
          );
        }
      } else {
        void notifyTaskRunFailed({
          agentId: currentTask.assigneeAgentId ?? undefined,
          errorCode,
          operationId: params.operationId,
          reason: 'error',
          taskId,
          taskIdentifier,
          taskName: currentTask.name ?? undefined,
          topicId,
          userId: this.userId,
          workspaceId: this.workspaceId,
        }).catch((error) =>
          log(
            'task-run failure notification failed for task=%s (non-fatal): %O',
            taskIdentifier,
            error,
          ),
        );
      }
    }

    // Bridge the finished task's handoff back to the creator conversation
    // Runs HERE — after all status transitions above — so the
    // bridge reads the settled task status. Doing it as a separate webhook
    // racing `on-topic-complete` could observe the pre-transition status and
    // silently drop the only callback for automation tasks that become terminal
    // in this path (e.g. a scheduled task hitting its execution cap).
    //
    // Verify-bound runs DEFER the callback to the verify settle path
    // (driveTaskFromVerify): the delivery isn't accepted until verify settles, so
    // the creator must not receive/act on the output here — if verify later fails,
    // the unaccepted output would already have been consumed.
    if (!verifyBound) await this.bridgeResultToCreator(params);

    // Heartbeat re-arm: re-read task state (status / context may have just
    // been mutated by the branches above) and decide whether to publish the
    // next tick.
    const finalTask = await this.taskModel.findById(taskId);
    if (finalTask) await this.maybeRearmHeartbeat(finalTask, reason);
  }

  /**
   * Write the run row's terminal status for this report, unless a newer
   * operation took the row over — checked inside the write, so a takeover that
   * lands after the early {@link isSupersededReport} check still wins.
   *
   * @returns `false` when the report was superseded and the lifecycle must stop.
   */
  private async settleRunRow(
    taskId: string,
    topicId: string,
    operationId: string,
    status: string,
  ): Promise<boolean> {
    const written = await this.taskTopicModel.updateStatus(taskId, topicId, status, {
      reportedOperationId: operationId,
    });
    // Nothing written: either there is no row to keep honest (the runner has
    // not recorded this run yet), or a newer run owns it.
    if (written !== false) return true;
    if (!(await this.isSupersededReport(topicId, operationId))) return true;

    log('onTopicComplete: op=%s lost topic=%s to a follow-up mid-settle', operationId, topicId);
    return false;
  }

  /**
   * Whether this report comes from a run that a newer operation has already
   * taken the run row over from. Fails open: a lookup failure keeps the
   * lifecycle's previous behaviour rather than dropping a real completion.
   */
  private async isSupersededReport(topicId: string, operationId: string): Promise<boolean> {
    try {
      return await this.taskTopicModel.isSupersededOperation(topicId, operationId);
    } catch (error) {
      log('superseded-run check failed for op=%s (non-fatal): %O', operationId, error);
      return false;
    }
  }

  /**
   * Settle a successful task and advance its dependency graph.
   *
   * This mirrors the completion side effects of TaskService.updateStatus
   * without importing TaskService here (TaskRunner already depends on this
   * lifecycle service). The dynamic import keeps that module cycle out of
   * initialization while preserving the runner's single cascade implementation.
   */
  /**
   * @param requestedByOperationId completes only while this run's deferred
   * completion request still holds, consuming it in the same write.
   * @returns whether this call completed the task.
   */
  private async completeTask(task: TaskItem, requestedByOperationId?: string): Promise<boolean> {
    const completedTask = requestedByOperationId
      ? await this.taskModel.completeIfCompletionRequested(task.id, requestedByOperationId)
      : await this.taskModel.updateStatusIfCurrent(task.id, 'running', 'completed', {
          completedAt: new Date(),
          error: null,
        });
    if (!completedTask) {
      log('task=%s not completed — no longer running or request withdrawn', task.identifier);
      return false;
    }

    if (completedTask.parentTaskId) {
      const parentTask = await this.taskModel.findById(completedTask.parentTaskId);
      if (parentTask && this.taskModel.shouldPauseAfterComplete(parentTask, task)) {
        await this.taskModel.updateStatus(parentTask.id, 'paused');
      }
    }

    const { TaskRunnerService } = await import('@/server/services/taskRunner');
    await new TaskRunnerService(this.db, this.userId, this.workspaceId).cascadeOnCompletion(
      task.id,
    );
    return true;
  }

  /**
   * Deliver the finished task's result back to the conversation that created
   * it. Always best-effort: a bridge failure must never affect task status, so
   * it's wrapped here and the underlying service also avoids throwing.
   */
  private async bridgeResultToCreator(params: TopicCompleteParams): Promise<void> {
    try {
      await new TaskResultBridgeService(this.db, this.userId, this.workspaceId).deliver({
        errorMessage: params.errorMessage,
        lastAssistantContent: params.lastAssistantContent,
        operationId: params.operationId,
        reason: params.reason,
        taskId: params.taskId,
        taskIdentifier: params.taskIdentifier,
        topicId: params.topicId,
      });
    } catch (error) {
      log('result bridge failed for task=%s (non-fatal): %O', params.taskIdentifier, error);
    }
  }

  /**
   * Append a failure to the durable lifecycle audit trail
   * (`context.lifecycle`). Unlike the live `tasks.error` column — cleared by
   * the next successful run — this history survives a later success so a missed
   * fire / prior pause stays diagnosable after the fact.
   *
   * When `extra.pauseReason` is set, also stamps `lastPausedAt`/`lastPauseReason`
   * (the failure fuse just auto-paused the task). When `extra.consecutiveFailures`
   * is set, mirrors it into `context.scheduler` so the schedule fuse persists.
   */
  private async recordAutomationError(
    task: TaskItem,
    errorText: string,
    trigger: TaskRunTrigger,
    extra?: {
      consecutiveFailures?: number;
      /** Why the fuse paused the task; only written together with `pauseReason`. */
      pauseCause?: TaskAutomationPauseCause | null;
      pauseReason?: string;
    },
  ): Promise<void> {
    const ctx = (task.context as { lifecycle?: TaskLifecycleAudit } | null) ?? {};
    const now = new Date().toISOString();

    const lifecycle: TaskLifecycleAudit = {
      errorCount: (ctx.lifecycle?.errorCount ?? 0) + 1,
      lastError: { at: now, message: errorText, trigger },
    };
    if (extra?.pauseReason) {
      lifecycle.lastPausedAt = now;
      lifecycle.lastPauseReason = extra.pauseReason;
    }

    const patch: Record<string, unknown> = { lifecycle };
    if (extra?.consecutiveFailures !== undefined) {
      const scheduler: TaskSchedulerContext = { consecutiveFailures: extra.consecutiveFailures };
      if (extra.pauseReason) scheduler.pauseCause = extra.pauseCause ?? null;
      patch.scheduler = scheduler;
    }

    await this.taskModel.updateContext(task.id, patch);
  }

  /**
   * Stamp a durable recovery marker when a successful automation tick clears a
   * prior error, and reset the consecutive-failure fuse. Only writes when the
   * task was actually in an error state — a clean run after a clean run is a
   * no-op so the audit stays low-noise.
   */
  private async recordAutomationRecovery(task: TaskItem): Promise<void> {
    const ctx = (task.context as { scheduler?: TaskSchedulerContext } | null) ?? {};
    const consecutiveFailures = ctx.scheduler?.consecutiveFailures ?? 0;
    const wasErrored = !!task.error || consecutiveFailures > 0;
    if (!wasErrored) return;

    const patch: Record<string, unknown> = {
      lifecycle: { lastRecoveredAt: new Date().toISOString() },
    };
    if (consecutiveFailures > 0) patch.scheduler = { consecutiveFailures: 0, pauseCause: null };

    await this.taskModel.updateContext(task.id, patch);
  }

  /**
   * Re-arm the next heartbeat tick after `onTopicComplete`.
   *
   * Skips when:
   *   - task is not in heartbeat mode or has no positive interval
   *   - task hit a terminal status (completed / canceled / failed)
   *   - an unresolved urgent brief exists for this task (human is waiting)
   *   - consecutive failures hit the fuse threshold (gives up until the user
   *     resolves the urgent error brief)
   */
  private async maybeRearmHeartbeat(task: TaskItem, reason: string): Promise<void> {
    if (task.automationMode !== 'heartbeat') return;
    if (!task.heartbeatInterval || task.heartbeatInterval <= 0) return;
    if (isTerminal(task.status)) return;

    const ctx = (task.context as { scheduler?: TaskSchedulerContext } | null) ?? {};
    const sched = ctx.scheduler ?? {};
    let consecutiveFailures = sched.consecutiveFailures ?? 0;

    if (reason === 'error') {
      consecutiveFailures += 1;
      if (consecutiveFailures >= AUTOMATION_FAILURE_FUSE) {
        log(
          'fuse blown: task=%s consecutiveFailures=%d — not re-arming',
          task.identifier,
          consecutiveFailures,
        );
        await this.taskModel.updateContext(task.id, {
          scheduler: { consecutiveFailures },
        });
        return;
      }
    } else if (reason === 'done') {
      consecutiveFailures = 0;
    }

    // Exclude `error` briefs from the human-waiting check: error briefs are
    // created on every error and are governed by the fuse counter above.
    // Without this exclusion, the urgent error brief from the *just-completed*
    // failure would block re-arm and the fuse threshold would be unreachable.
    if (await this.briefModel.hasUnresolvedUrgentByTask(task.id, { excludeTypes: ['error'] })) {
      log('skip re-arm: task=%s has unresolved urgent brief', task.identifier);
      await this.taskModel.updateContext(task.id, {
        scheduler: { consecutiveFailures },
      });
      return;
    }

    try {
      const scheduler = createTaskSchedulerModule();
      const tickToken = randomUUID();

      // Cancel any prior tick (defensive — we usually wouldn't have one
      // pending here, since the prior tick has already fired to bring us
      // into onTopicComplete).
      if (sched.tickMessageId) {
        await scheduler.cancelScheduled(sched.tickMessageId).catch(() => undefined);
      }

      const tickMessageId = await scheduler.scheduleNextTopic({
        delay: task.heartbeatInterval,
        taskId: task.id,
        tickToken,
        userId: this.userId,
      });

      await this.taskModel.updateContext(task.id, {
        scheduler: {
          consecutiveFailures,
          scheduledAt: new Date().toISOString(),
          tickMessageId,
          tickToken,
        },
      });

      log(
        're-armed task=%s delay=%ds messageId=%s',
        task.identifier,
        task.heartbeatInterval,
        tickMessageId,
      );
    } catch (e) {
      console.warn('[TaskLifecycle] re-arm failed:', e);
    }
  }

  /**
   * Generate handoff summary and update topic title via LLM.
   * Writes to task_topics handoff fields + updates topic title.
   *
   * Returns the run's earlier report when the model judged the last message to
   * be only a trailing remark after it, so the caller persists the report as
   * the run's output. Returns undefined otherwise, or when synthesis failed.
   */
  private async generateHandoff(
    taskId: string,
    taskIdentifier: string,
    topicId: string,
    lastAssistantContent: string,
    currentTask: any,
  ): Promise<string | undefined> {
    try {
      const [{ model, provider }, responseLanguage, earlierReport] = await Promise.all([
        (this.systemAgentService as any).getTaskModelConfig('topic'),
        this.systemAgentService.getUserLocale(),
        this.findEarlierRunReport(topicId, lastAssistantContent),
      ]);

      const payload = chainTaskTopicHandoff({
        earlierReport,
        lastAssistantContent,
        responseLanguage,
        taskInstruction: currentTask?.instruction || '',
        taskName: currentTask?.name || taskIdentifier,
      });

      const modelRuntime = await initModelRuntimeFromDB(
        this.db,
        this.userId,
        provider,
        this.workspaceId,
      );
      const result = await modelRuntime.generateObject(
        {
          messages: payload.messages as any[],
          model,
          schema: { name: TASK_TOPIC_HANDOFF_SCHEMA_NAME, schema: TASK_TOPIC_HANDOFF_SCHEMA },
        },
        {
          metadata: { trigger: RequestTrigger.Task },
          tracing: {
            promptVersion: TASK_TOPIC_HANDOFF_PROMPT_VERSION,
            scenario: TRACING_SCENARIOS.TaskHandoff,
            schemaName: TASK_TOPIC_HANDOFF_SCHEMA_NAME,
          } satisfies TracingOptions,
        },
      );

      const { finalIsTrailingRemark, ...handoff } = result as {
        finalIsTrailingRemark?: boolean;
        keyFindings?: string[];
        nextAction?: string;
        summary?: string;
        title?: string;
      };

      if (handoff.title) {
        await this.topicModel.update(topicId, { title: sanitizeNullBytes(handoff.title) });
      }

      // Store handoff in task_topics dedicated fields. `handoff.content` (the raw
      // last message) is persisted separately in onTopicComplete so it survives
      // even when this LLM synthesis throws.
      await this.taskTopicModel.updateHandoff(taskId, topicId, handoff);

      log('handoff generated for topic %s: title=%s', topicId, handoff.title);
      if (earlierReport && finalIsTrailingRemark) return earlierReport;
    } catch (e) {
      console.warn('[TaskLifecycle] handoff generation failed:', e);
    }
  }

  /**
   * The run's earlier report, a candidate for its real output when its last
   * message may only be a trailing remark. Best-effort: a failed read leaves
   * the handoff to the last message alone.
   */
  private async findEarlierRunReport(
    topicId: string,
    lastAssistantContent: string,
  ): Promise<string | undefined> {
    try {
      const replies = await this.messageModel.listLatestTurnAssistantContents({
        limit: RUN_REPORT_LOOKBACK,
        topicId,
      });
      return selectEarlierRunReport(replies, lastAssistantContent);
    } catch (e) {
      log('earlier run report lookup failed for topic %s (non-fatal): %O', topicId, e);
    }
  }

  /**
   * Programmatic brief synthesis for a completed topic.
   *
   * Fired only in `brief.mode === 'auto'` and only when neither the error nor
   * the judge path has already produced a brief. Two-stage decision:
   *  1. Rule layer (`shouldEmitTopicBrief`) — deterministic. Returns
   *     `'yes'` / `'no'` (caller persists the verdict and is done with the
   *     decision phase) or `'unknown'` (defer to LLM).
   *  2. LLM judge (`chainJudgeBriefEmit`) — semantic. Runs only on the
   *     `'unknown'` branch, returns `{emit, reason}` for content the rule
   *     can't classify (manual/non-scheduled topic with non-trivial output).
   *
   * The verdict (rule or LLM) is persisted to `taskTopics.handoff.briefDecision`
   * so the emit/skip outcome is auditable per topic. Generation
   * (`chainGenerateBrief`) is a separate LLM call that runs only when the
   * decision is `emit: true` — never wasting tokens drafting copy for a
   * brief that won't be persisted.
   *
   * Failures are swallowed — a missing brief should never block the task
   * lifecycle. The caller still proceeds to the post-tick state transition.
   */
  private async synthesizeTopicBrief(
    taskId: string,
    taskIdentifier: string,
    topicId: string,
    lastAssistantContent: string,
    reason: string,
    currentTask: TaskItem,
    { operationId, reachedChannel = false }: { operationId: string; reachedChannel?: boolean },
  ): Promise<void> {
    try {
      const reviewConfig = this.taskModel.getReviewConfig(currentTask);
      const decisionInput = {
        hasReviewConfigEnabled: !!reviewConfig?.enabled,
        isTrivialContent: isTrivialAssistantContent(lastAssistantContent),
        reachedChannel,
        reason,
        // We've already returned upstream when reviewTerminated was true; the
        // remaining decision lives in shouldEmitTopicBrief itself.
        reviewTerminated: false,
        task: currentTask,
      };

      const ruleVerdict = shouldEmitTopicBrief(decisionInput);

      // Inputs needed by both the LLM judge (when ruleVerdict === 'unknown')
      // and by chainGenerateBrief (when emit ends up true). Hoisted so we
      // only fetch them once.
      const topicLink = await this.taskTopicModel.findByTopicId(topicId);
      const topicStartedAt = topicLink?.createdAt ?? new Date(0);
      const pinnedDocs = await this.taskModel.getDocumentsPinnedSince(taskId, topicStartedAt);
      const artifacts: BriefArtifacts = { documents: pinnedDocs };
      const handoff = (topicLink?.handoff as TaskTopicHandoff | null) ?? null;

      const [{ model, provider }, responseLanguage] = await Promise.all([
        (this.systemAgentService as any).getTaskModelConfig('topic'),
        this.systemAgentService.getUserLocale(),
      ]);

      let decision: BriefDecision;
      if (ruleVerdict.emit === 'unknown') {
        // Rule can't decide — ask the LLM judge. Title/summary are NOT
        // produced here; they come from chainGenerateBrief if emit=true.
        const judgePayload = chainJudgeBriefEmit({
          artifacts,
          handoff,
          lastAssistantContent,
          taskInstruction: currentTask.instruction || '',
          taskName: currentTask.name || taskIdentifier,
        });

        const modelRuntime = await initModelRuntimeFromDB(
          this.db,
          this.userId,
          provider,
          this.workspaceId,
        );
        const judgeResult = (await modelRuntime.generateObject(
          {
            messages: judgePayload.messages as any[],
            model,
            schema: { name: JUDGE_BRIEF_EMIT_SCHEMA_NAME, schema: JUDGE_BRIEF_EMIT_SCHEMA },
          },
          {
            metadata: { trigger: RequestTrigger.Task },
            tracing: {
              promptVersion: JUDGE_BRIEF_EMIT_PROMPT_VERSION,
              scenario: TRACING_SCENARIOS.TaskBriefJudge,
              schemaName: JUDGE_BRIEF_EMIT_SCHEMA_NAME,
            } satisfies TracingOptions,
          },
        )) as { emit?: boolean; reason?: string };

        decision = {
          decidedAt: new Date().toISOString(),
          emit: judgeResult.emit === true,
          model,
          reason: judgeResult.reason || 'llm-judge-unknown',
          source: 'llm-judge',
        };
      } else {
        decision = {
          decidedAt: new Date().toISOString(),
          emit: ruleVerdict.emit === 'yes',
          reason: ruleVerdict.reason,
          source: 'rule',
        };
      }

      // Persist the decision regardless of outcome — gives the operator a
      // per-topic audit trail of why a brief was or wasn't produced.
      await this.taskTopicModel.updateBriefDecision(taskId, topicId, decision);

      if (!decision.emit) {
        log(
          'synthesize: skip task=%s topic=%s source=%s reason=%s',
          taskIdentifier,
          topicId,
          decision.source,
          decision.reason,
        );
        return;
      }

      const briefType = selectBriefType(decisionInput);

      const payload = chainGenerateBrief({
        artifacts,
        handoff,
        lastAssistantContent,
        responseLanguage,
        taskInstruction: currentTask.instruction || '',
        taskName: currentTask.name || taskIdentifier,
      });

      const modelRuntime = await initModelRuntimeFromDB(
        this.db,
        this.userId,
        provider,
        this.workspaceId,
      );
      // Pre-allocate the tracing row id so it can be stamped onto the brief —
      // the user's later resolve action (approve / feedback / ignore) is then
      // reported back as implicit feedback against this exact generation.
      //
      // Gate on tracing being enabled: with no store configured the hook never
      // writes a row, so stamping an id would make every resolve's feedback
      // call resolve to NOT_FOUND.
      const briefTracingId = getLLMGenerationTracingService().isEnabled()
        ? randomUUID()
        : undefined;
      const result = await modelRuntime.generateObject(
        {
          messages: payload.messages as any[],
          model,
          schema: { name: GENERATE_BRIEF_SCHEMA_NAME, schema: GENERATE_BRIEF_SCHEMA },
        },
        {
          metadata: { trigger: RequestTrigger.Task },
          tracing: {
            promptVersion: GENERATE_BRIEF_PROMPT_VERSION,
            scenario: TRACING_SCENARIOS.TaskBrief,
            schemaName: GENERATE_BRIEF_SCHEMA_NAME,
            topicId,
            tracingId: briefTracingId,
          } satisfies TracingOptions,
        },
      );

      const generated = result as { noChange?: boolean; summary?: string; title?: string };
      if (!generated.title || !generated.summary) {
        log(
          'synthesize: LLM returned empty title/summary task=%s topic=%s',
          taskIdentifier,
          topicId,
        );
        return;
      }

      // `result` briefs render a fixed approval UI and intentionally have no
      // default actions — see DEFAULT_BRIEF_ACTIONS comment.
      const actions = briefType === 'result' ? null : (DEFAULT_BRIEF_ACTIONS[briefType] ?? null);

      const noChange = generated.noChange === true;
      const run = { operationId, topicId };
      const surface = noChange ? undefined : await findRunBriefSurface(this.messageModel, run);

      await this.briefModel.create({
        actions,
        agentId: currentTask.assigneeAgentId || undefined,
        artifacts,
        metadata: {
          ...briefSurfaceMetadata(noChange, surface),
          ...(briefTracingId && { tracingId: briefTracingId }),
        },
        priority: selectBriefPriority(decisionInput, noChange),
        summary: generated.summary,
        taskId,
        title: generated.title,
        topicId,
        trigger: 'task',
        type: briefType,
      });

      log('synthesize: brief created task=%s topic=%s type=%s', taskIdentifier, topicId, briefType);
    } catch (e) {
      console.warn('[TaskLifecycle] brief synthesis failed:', e);
    }
  }
}
