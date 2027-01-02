import { randomUUID } from 'node:crypto';

import { A2uiIdentifier } from '@lobechat/builtin-tool-a2ui';
import { AcceptanceEvidenceIdentifier } from '@lobechat/builtin-tool-acceptance-evidence';
import { BriefIdentifier } from '@lobechat/builtin-tool-brief';
import { ChannelIdentifier, INBOX_SESSION_ID } from '@lobechat/const';
import type {
  ChatTopicMetadata,
  ExecAgentResult,
  TaskContext,
  TaskItem,
  TaskRunTrigger,
} from '@lobechat/types';
import {
  getHeterogeneousTaskModelProvider,
  readTaskExecutionConfig,
  resolveHeterogeneousModelOverride,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';

import { isChannelEnabled } from '@/business/server/channel/featureGate';
import { TopicTrigger } from '@/const/topic';
import { AgentModel } from '@/database/models/agent';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { BriefModel } from '@/database/models/brief';
import { TaskModel } from '@/database/models/task';
import { TaskTopicModel } from '@/database/models/taskTopic';
import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { AiAgentService } from '@/server/services/aiAgent';
import { BRIEF_CARD_INSTRUCTION } from '@/server/services/brief/surface';
import { resolveFailedRunStatus } from '@/server/services/goal/recoveryPolicy';
import { taskChannelDeliveryRun } from '@/server/services/task/channelDelivery';
import { resolveMissingTaskModelConfig } from '@/server/services/task/modelSnapshot';
import { createTaskRunHooks } from '@/server/services/task/runHooks';
import { getBriefMode } from '@/server/services/taskLifecycle/synthesize';
import { readTaskSkillIds } from '@/server/services/userSkill';
import { startEarlyAfter } from '@/server/utils/scheduleAfterResponse';

import { hostCommandId } from '../goAgentRuntime/identity';
import { wasAccepted } from '../goAgentRuntime/start/command';
import { buildTaskPrompt } from './buildTaskPrompt';
import { taskRunCredentialMetadata } from './credentialAllowance';
import {
  isSameTopicExecution,
  resolveRunDeviceId,
  resolveTaskRunExecution,
  resolveTopicExecutionPatch,
} from './resolveRunExecution';
import { clearBlockingRun } from './runConflict';
import { taskRunMetadata } from './runProvenance';

const log = debug('task-runner');

/** Concurrent writers are rare; a few re-reads settle them or fail the kickoff. */
const SYNC_TOPIC_EXECUTION_ATTEMPTS = 3;

/** A continued topic moved for one run only, and how to move it back. */
interface TopicRetarget {
  previous: ChatTopicMetadata;
  written: ChatTopicMetadata;
}

export interface RunTaskParams {
  /** Extra builtin tools this run mounts for the task, e.g. the Goal report tool. */
  additionalPluginIds?: string[];
  /** Canonical cron time or heartbeat lease token. Internal scheduler input only. */
  automationOccurrence?: string;
  continueTopicId?: string;
  /** Explicit device target for this run only. The Task itself does not retain the binding. */
  deviceId?: string;
  extraPrompt?: string;
  /** Optional per-operation cap. Omitted means the agent runtime remains uncapped. */
  maxSteps?: number;
  /**
   * Replaces the Task's pinned model once the run starts. Persisted on the Task, so
   * retries, continued runs and scheduled ticks stay on it instead of the old pin.
   */
  model?: string;
  /** Persist the dispatch owner's operation link before any execution starts. */
  onOperationCreated?: (operationId: string) => Promise<void>;
  /** Provider for `model`. Omitted means it resolves like a model-only Task override. */
  provider?: string;
  /**
   * The runner's user started this run themselves in LobeHub, not an Agent, a dependency or an API
   * call on their behalf. Set only by `task.run` for a person session.
   */
  startedByPerson?: boolean;
  taskId: string;
  /**
   * What triggered this run. Defaults to `'manual'` — the ad-hoc "run now"
   * path (TRPC `task.run`, agent `runTask` tool). The scheduler ticks pass
   * `'schedule'` / `'heartbeat'` so the lifecycle can tell an ad-hoc run apart
   * from an automation tick ().
   */
  trigger?: TaskRunTrigger;
}

export interface RunTaskResult extends ExecAgentResult {
  taskId: string;
  taskIdentifier: string;
}

/**
 * TaskRunnerService — orchestrates a single Task run.
 *
 * Used by:
 *   - `task.run` TRPC mutation (user-triggered)
 *   - `heartbeat-tick` workflow handler (QStash self-rescheduling)
 */
export class TaskRunnerService {
  private agentModel: AgentModel;
  private briefModel: BriefModel;
  private db: LobeChatDatabase;
  private taskModel: TaskModel;
  private taskTopicModel: TaskTopicModel;
  private topicModel: TopicModel;
  private userId: string;

  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.agentModel = new AgentModel(db, userId, workspaceId);
    this.taskModel = new TaskModel(db, userId, workspaceId);
    this.taskTopicModel = new TaskTopicModel(db, userId, workspaceId);
    this.topicModel = new TopicModel(db, userId, workspaceId);
    this.briefModel = new BriefModel(db, userId, workspaceId);
  }

  /**
   * Mirror a task's execution selection onto a topic one of its runs continues.
   *
   * Deliberately NOT swallowed: the topic's stored directory outranks the
   * selection this run brings, so an unsynced topic means the run may start in
   * the previous machine's directory — failing the kickoff (and letting the
   * caller's error path restore the task's resting state) is better than
   * running somewhere the user did not pin.
   *
   * Returns the write and the topic's previous execution axes when a device
   * named for this run only took part in it: that retarget is not the task's
   * standing selection, so the caller restores it if the run never starts.
   * The write only lands while the topic still matches the snapshot it was
   * computed from, so `previous` is exactly what it replaced; a concurrent
   * change is re-read and the patch recomputed against it.
   */
  private async syncTopicExecution(
    topicId: string,
    taskConfig: Record<string, unknown>,
    runDeviceId: string | undefined,
    requestedDeviceId: string | undefined,
  ): Promise<TopicRetarget | undefined> {
    for (let attempt = 0; attempt < SYNC_TOPIC_EXECUTION_ATTEMPTS; attempt++) {
      const topic = await this.topicModel.findById(topicId);
      if (!topic) return;

      const patch = resolveTopicExecutionPatch(
        topic.metadata,
        taskConfig,
        runDeviceId,
        requestedDeviceId,
      );
      if (!patch) return;

      const updated = await this.topicModel.updateMetadata(topicId, patch, {
        onlyIf: (current) => isSameTopicExecution(current, topic.metadata),
      });
      if (updated.length === 0) continue;

      log('runTask: synced topic %s execution metadata', topicId);

      if (!requestedDeviceId) return;
      return {
        // `undefined` clears an axis on restore, same as in the patch itself.
        previous: {
          boundDeviceId: topic.metadata?.boundDeviceId,
          repos: topic.metadata?.repos,
          workingDirectory: topic.metadata?.workingDirectory,
          workingDirectoryConfig: topic.metadata?.workingDirectoryConfig,
        },
        written: patch,
      };
    }

    throw new Error(`Topic ${topicId} execution kept changing while this run was starting`);
  }

  /** The run begins once the Task has it on record: it may end as soon as it began. */
  async runTask(params: RunTaskParams): Promise<RunTaskResult> {
    return startEarlyAfter(() => this.startRun(params));
  }

  private async startRun(params: RunTaskParams): Promise<RunTaskResult> {
    const {
      additionalPluginIds,
      taskId,
      continueTopicId,
      deviceId,
      extraPrompt,
      maxSteps,
      model,
      onOperationCreated,
      provider,
      startedByPerson,
      trigger = 'manual',
    } = params;

    const task = await this.taskModel.findById(taskId);
    if (!task) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Task not found' });
    }
    // Archived tasks are hidden from every list, so a run would go unseen.
    // Every execution path (manual, tick, dependency unlock, goal) lands here.
    if (task.archivedAt) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Restore this archived task before running it',
      });
    }

    const occurrence =
      trigger === 'schedule' || trigger === 'heartbeat' ? params.automationOccurrence : undefined;
    const turnSource = {
      kind: 'task' as const,
      sourceId: JSON.stringify([task.id, trigger, occurrence ?? randomUUID()]),
    };
    if (occurrence && readGoAgentRuntimeDeployment()) {
      // Check before transitioning the task: a retry after a successful
      // completion must not set it back to running or count a second topic.
      const accepted = await wasAccepted(
        { db: this.db, userId: this.userId, workspaceId: this.workspaceId },
        hostCommandId(turnSource, task.assigneeAgentId ?? ''),
      );
      if (accepted)
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'This automation occurrence was already accepted.',
        });
    }

    // Track whether *this* invocation transitioned the task to 'running'. The
    // catch-block rollback must only fire when we own the running state —
    // otherwise an early failure (e.g. CONFLICT thrown because a concurrent
    // run is in flight) would clobber the in-flight run's status to 'paused'.
    let weSetRunning = false;
    // A continued topic retargeted for this run only, and what to put back if
    // the run is not accepted — see `syncTopicExecution`.
    let topicRetarget: TopicRetarget | undefined;
    let runAccepted = false;

    try {
      if (!task.assigneeAgentId) {
        const inboxAgent = await this.agentModel.getBuiltinAgent(INBOX_SESSION_ID);
        if (!inboxAgent) {
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Failed to resolve fallback inbox agent for task',
          });
        }
        // A human-assigned task still executes via the inbox agent, but the
        // fallback must stay ephemeral — persisting it would silently replace
        // the member assignment on the first run.
        if (!task.assigneeUserId) {
          // Goes through the logging path like every other assignee write: the
          // chip visibly flips from unassigned to the inbox agent, so the feed
          // has to be able to say who did it. No actor — nobody asked for this
          // one, the runner needed an agent to execute with.
          await this.taskModel.updateWithLog(task.id, { assigneeAgentId: inboxAgent.id }, {});
        }
        task.assigneeAgentId = inboxAgent.id;
      }

      const existingTopics = await this.taskTopicModel.findByTaskId(task.id);

      // A `running` row may be a leftover whose operation ended long ago; those
      // are settled here, and a real concurrent run is refused with its state.
      const blockingRuns = existingTopics.filter(
        (t) => t.status === 'running' && (!continueTopicId || t.topicId === continueTopicId),
      );
      // A run that reported its automation tick had nothing to do settles
      // `skipped` here too, as its lost completion hook would have.
      const skippedOperationId = task.automationMode
        ? ((task.context as TaskContext | null)?.skip?.requestedByOperationId ?? undefined)
        : undefined;
      for (const row of blockingRuns) {
        await clearBlockingRun(
          { db: this.db, userId: this.userId, workspaceId: this.workspaceId },
          row,
          { continuing: !!continueTopicId, skippedOperationId },
        );
      }

      // Auto-detect and clean up timed-out topics
      if (task.lastHeartbeatAt && task.heartbeatTimeout) {
        const elapsed = (Date.now() - new Date(task.lastHeartbeatAt).getTime()) / 1000;
        if (elapsed > task.heartbeatTimeout) {
          await this.taskTopicModel.timeoutRunning(task.id);
        }
      }

      // A heterogeneous runtime ignores a pair it cannot use, so the run would
      // report success on the Agent's own model. Refuse it before the Task moves.
      if (model) {
        const { heterogeneousProvider } =
          (await this.agentModel.getAgentAgencyConfig(task.assigneeAgentId!)) ?? {};
        if (
          heterogeneousProvider &&
          !resolveHeterogeneousModelOverride(heterogeneousProvider, {
            model,
            provider: provider ?? getHeterogeneousTaskModelProvider(heterogeneousProvider),
          })
        ) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: provider
              ? `This agent's runtime cannot run ${model} on provider ${provider}.`
              : `This agent's runtime cannot run ${model} without a provider it is bound to.`,
          });
        }
      }

      const {
        acceptanceEnabled,
        context: promptContext,
        fileIds: attachmentFileIds,
        prompt,
      } = await buildTaskPrompt(
        task,
        {
          briefModel: this.briefModel,
          db: this.db,
          taskModel: this.taskModel,
          taskTopicModel: this.taskTopicModel,
          userId: this.userId,
          workspaceId: this.workspaceId,
        },
        extraPrompt,
      );

      if (task.status !== 'running') {
        // Conditional on the status read above: a task deleted (or started by
        // another caller) in the meantime must not get an agent dispatched.
        const started = await this.taskModel.updateStatusIfCurrent(
          task.id,
          task.status,
          'running',
          { error: null, startedAt: new Date() },
        );
        if (!started) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'The task changed or was deleted before its run could start.',
          });
        }
        // An archive that committed between the read above and this write is
        // visible on the returned row: hand the status back and refuse the run.
        if (started.archivedAt) {
          await this.taskModel.updateStatusIfCurrent(task.id, 'running', task.status, {
            error: task.error ?? null,
          });
          throw new TRPCError({
            code: 'PRECONDITION_FAILED',
            message: 'Restore this archived task before running it',
          });
        }
        weSetRunning = true;
      } else if (task.error) {
        await this.taskModel.update(task.id, { error: null });
      }

      const agentRef = task.assigneeAgentId!;
      const isSlug = !agentRef.startsWith('agt_');

      // A Task run executes server-side and nobody streams it from the result,
      // so no caller (`task.run`, the REST runs route, ticks, goals) needs the
      // gateway token `execAgent` would otherwise sign and hand back.
      const aiAgentService = new AiAgentService(this.db, this.userId, {
        withholdGatewayToken: true,
        workspaceId: this.workspaceId,
      });
      const taskIdentifier = task.identifier;

      const checkpoint = this.taskModel.getCheckpointConfig(task);
      const reviewConfig = this.taskModel.getReviewConfig(task);
      // Default mode is 'auto' — brief synthesis happens programmatically in
      // TaskLifecycleService.synthesizeTopicBrief. 'agent' is an explicit
      // escape hatch that re-mounts the legacy createBrief tool surface.
      const briefMode = getBriefMode(task);
      const pluginIds: string[] = [];
      // Mount BriefIdentifier (createBrief + requestCheckpoint) only in the
      // legacy 'agent' path; in 'auto' the agent must not also call
      // createBrief or we'd double up.
      if (briefMode === 'agent' && !reviewConfig?.enabled && checkpoint.onAgentRequest !== false) {
        // With the card tool, since createBrief can carry a card this run drew.
        pluginIds.push(BriefIdentifier, A2uiIdentifier);
      }
      // The Acceptance runs inside the Task, so the builder needs listCriteria +
      // submitEvidence for the whole run — not only in the post-run evidence
      // turn, which mounts this tool exclusively and therefore can only ever
      // restate text it already wrote.
      if (acceptanceEnabled) pluginIds.push(AcceptanceEvidenceIdentifier);
      // The reads of the group Channels both this run's person and its Agent are in; a Task run gets
      // nothing else of that tool (`channelReadOnly`).
      if (await isChannelEnabled(this.userId).catch(() => false)) pluginIds.push(ChannelIdentifier);
      if (additionalPluginIds) pluginIds.push(...additionalPluginIds);

      const taskConfig = (task.config ?? {}) as Record<string, unknown>;
      // Skills the task itself names for every run — a goal batch's units name
      // the batch's plan skill — so a re-run or a manual run loads them too.
      pluginIds.push(...readTaskSkillIds(taskConfig));
      // A task whose results post to a Channel is told so, and may answer with a card.
      const channelDelivery = taskChannelDeliveryRun(taskConfig);
      if (channelDelivery) pluginIds.push(...channelDelivery.additionalPluginIds);
      // Otherwise the brief written after the run can carry a card. Not for a run that gets no
      // such brief (a review or a Goal reports it), nor an external agent, which has no card tool.
      const drawsBriefCard =
        !channelDelivery &&
        briefMode === 'auto' &&
        !reviewConfig?.enabled &&
        trigger !== 'goal' &&
        !(await this.agentModel.getAgentAgencyConfig(agentRef))?.heterogeneousProvider;
      if (drawsBriefCard) pluginIds.push(A2uiIdentifier);

      // The pin never follows later Agent changes, so a stale pin is corrected
      // here. A model-only override drops the previous provider and resolves one
      // from the assignee in the backfill below; that pairing is not checked
      // against what the provider serves.
      if (model) {
        Object.assign(taskConfig, { model, provider });
      }

      // Backfill model snapshot for tasks created before the snapshot logic
      // landed, or whose assignee was set after creation. Once written, the
      // task is pinned to this model regardless of later agent default changes.
      // Only missing fields are filled: a legacy model-only override keeps its model.
      if (typeof taskConfig.model !== 'string' || typeof taskConfig.provider !== 'string') {
        const snapshot = await this.agentModel.getAgentModelConfig(agentRef);
        if (snapshot) {
          const agencyConfig = await this.agentModel.getAgentAgencyConfig(agentRef);
          const missing = resolveMissingTaskModelConfig(
            taskConfig,
            snapshot,
            getHeterogeneousTaskModelProvider(agencyConfig?.heterogeneousProvider),
          );
          // A replacement is only written once its run starts, below.
          if (!model) await this.taskModel.updateTaskConfig(task.id, missing);
          Object.assign(taskConfig, missing);
        }
      }

      // The execution selection the task itself carries — a pinned device and/or
      // a working directory. Undefined when the task pins nothing, in which case
      // the run keeps inheriting the assignee agent's target and cwd.
      const taskExecution = readTaskExecutionConfig(taskConfig);
      // The device the run will actually use. It differs from the task's pin
      // when the caller names another device for this run (`--device`), or when
      // the author FIXED the agent's target, and that difference decides
      // whether the directory may travel: see `resolveTaskRunExecution`. A
      // requested device goes through the policy even when the task pins
      // nothing — a fixed target replaces it all the same.
      const runDeviceId =
        taskExecution || deviceId
          ? resolveRunDeviceId(
              taskExecution,
              await this.agentModel.getAgentAgencyConfig(agentRef),
              this.workspaceId,
              deviceId,
            )
          : undefined;
      const runExecution = resolveTaskRunExecution(taskExecution, runDeviceId, deviceId);

      // A continued topic keeps its own metadata (`turnSetup` stamps
      // `initialTopicMetadata` only for a topic it creates) and those stored
      // values outrank what this run brings — the directory this task pins would
      // be ignored, and the previous machine's kept. Stamp the task's selection
      // onto the topic first; see `resolveTopicExecutionPatch`.
      if (continueTopicId) {
        topicRetarget = await this.syncTopicExecution(
          continueTopicId,
          taskConfig,
          runDeviceId,
          deviceId,
        );
      }

      log('runTask: %s (continue=%s, model=%s)', taskIdentifier, continueTopicId, model);

      const result = await aiAgentService.execAgent({
        turnSource,
        // What started this run, on the operation itself: a tool deciding whether
        // an unattended run is the owner's own automation reads it from there.
        onOperationCreated: async (operationId) => {
          await new AgentOperationModel(this.db, this.userId, this.workspaceId).mergeMetadata(
            operationId,
            {
              ...taskRunMetadata(task.id, trigger),
              // Keys the responsible person allowed on the Task, for a tick of the Task as it is,
              // or their own trial run of it. A continued topic or another device or model is not
              // the run a tick would do.
              ...taskRunCredentialMetadata(task, {
                context: promptContext,
                extraPrompt,
                startedBy:
                  startedByPerson && !continueTopicId && !deviceId && !model
                    ? this.userId
                    : undefined,
                trigger,
              }),
            },
          );
          await onOperationCreated?.(operationId);
        },
        ...(isSlug ? { slug: agentRef } : { agentId: agentRef }),
        additionalPluginIds: [...new Set(pluginIds)],
        ...(typeof taskConfig.model === 'string' && { model: taskConfig.model }),
        ...(typeof taskConfig.provider === 'string' && { provider: taskConfig.provider }),
        hooks: createTaskRunHooks({
          db: this.db,
          taskId: task.id,
          taskIdentifier: task.identifier,
          trigger,
          userId: this.userId,
          workspaceId: this.workspaceId,
        }),
        ...(attachmentFileIds.length > 0 ? { fileIds: attachmentFileIds } : {}),
        ...(maxSteps ? { maxSteps } : {}),
        ...(channelDelivery && { instructions: channelDelivery.instructions }),
        ...(drawsBriefCard && { instructions: BRIEF_CARD_INSTRUCTION }),
        prompt,
        taskId: task.id,
        title: extraPrompt ? extraPrompt.slice(0, 100) : task.name || task.identifier,
        trigger: TopicTrigger.RunTask,
        userInterventionConfig: { approvalMode: 'headless' },
        // The caller's device for this run, else the task's own pin. `deviceId`
        // forces device routing unless the agent's selection policy is `fixed`
        // (author-controlled targets stay authoritative — same rule the chat
        // picker follows), and the directory rides into the topic this run creates.
        ...(runExecution?.deviceId ? { deviceId: runExecution.deviceId } : {}),
        ...(continueTopicId || runExecution?.initialTopicMetadata
          ? {
              appContext: {
                ...(continueTopicId && { topicId: continueTopicId }),
                // A continued topic keeps its own metadata (the server ignores
                // this for an existing topic), so it is only meaningful on a
                // fresh run — sent anyway so the task's intent is not lost if
                // that ever changes.
                ...(runExecution?.initialTopicMetadata && {
                  initialTopicMetadata: runExecution.initialTopicMetadata,
                }),
              },
            }
          : {}),
      });

      if (!result.success) {
        // execAgent reports a dispatch or startup failure as a result rather
        // than a throw (`startOperation`, `heteroDispatch`): the assistant
        // bubble already carries the error and the run's lifecycle hooks have
        // fired. Booking that dead operation as a running topic would leave
        // the Task looking in flight — a goal coordinator would even record a
        // `started_run` for it — with nothing left to ever settle it. Keep the
        // attempt visible as a failed run, then fail the kickoff like any other.
        if (result.topicId && !continueTopicId) {
          await this.taskModel.incrementTopicCount(task.id);
          await this.taskModel.updateCurrentTopic(task.id, result.topicId);
          await this.taskTopicModel.add(task.id, result.topicId, {
            operationId: result.operationId,
            seq: (task.totalTopics || 0) + 1,
            trigger,
          });
        }
        if (result.topicId) {
          await this.taskTopicModel.updateStatus(
            task.id,
            result.topicId,
            resolveFailedRunStatus(result.error),
          );
        }
        throw new Error(result.error || result.message || 'Agent run failed to start');
      }
      // The operation may now be live on the requested device: bookkeeping that
      // fails below must not move its topic back to the previous machine.
      runAccepted = true;

      // Written only with the recorded run, so a replacement that cannot start never
      // costs the Task its previous pin, and a failed write cannot strand a live run.
      // `null` clears the stale provider when none was resolved.
      const replacedPin = model
        ? { model, provider: typeof taskConfig.provider === 'string' ? taskConfig.provider : null }
        : undefined;

      if (result.topicId) {
        const topicId = result.topicId;
        // Record the run under the task's row lock (see TaskService.deleteTask).
        // If the task was deleted — or canceled, e.g. by a Goal retiring its
        // node — while this run was being dispatched, whoever did it found no
        // topic to stop yet. Nobody else will stop it, so stop it here instead
        // of recording an operation that keeps running behind the cancellation.
        // A claim withdrawn mid-startup is the same case: closing or restarting
        // a goal puts a claimed Task with no recorded run back to `backlog`.
        const recorded = await this.db.transaction(async (tx) => {
          const taskModel = new TaskModel(tx, this.userId, this.workspaceId);
          const taskTopicModel = new TaskTopicModel(tx, this.userId, this.workspaceId);
          if (!(await taskModel.lockForUpdate(task.id))) return 'deleted' as const;
          const current = await taskModel.findById(task.id);
          if (current?.status === 'canceled') return 'canceled' as const;
          if (current?.status === 'backlog') return 'withdrawn' as const;
          if (continueTopicId) {
            await taskTopicModel.updateStatus(task.id, continueTopicId, 'running');
            await taskTopicModel.updateOperationId(task.id, continueTopicId, result.operationId);
            await taskModel.updateCurrentTopic(task.id, continueTopicId);
          } else {
            await taskModel.incrementTopicCount(task.id);
            await taskModel.updateCurrentTopic(task.id, topicId);
            await taskTopicModel.add(task.id, topicId, {
              operationId: result.operationId,
              seq: (task.totalTopics || 0) + 1,
              trigger,
            });
          }
          if (replacedPin) await taskModel.updateTaskConfig(task.id, replacedPin);
          return 'recorded' as const;
        });
        if (recorded !== 'recorded') {
          const stop = await aiAgentService
            .interruptTask({ operationId: result.operationId })
            .catch((error) => {
              log('runTask: failed to stop orphaned run: %O', error);
              return undefined;
            });
          // Same confirmation gate as TaskService.interruptTaskOperation.
          const stopped = !!stop?.success && stop.deviceCancellationConfirmed !== false;
          // Nothing is left running on the requested device, so its retarget
          // goes back like any other kickoff that did not start.
          if (stopped) runAccepted = false;
          throw new TRPCError({
            code: stopped
              ? recorded === 'deleted'
                ? 'NOT_FOUND'
                : 'CONFLICT'
              : 'INTERNAL_SERVER_ERROR',
            message: stopped
              ? `The task was ${recorded} while its run was starting; the run was stopped.`
              : `The task was ${recorded} while its run was starting, and stopping that run (operation ${result.operationId}) could not be confirmed.`,
          });
        }
      }

      if (!result.topicId && replacedPin) {
        await this.taskModel.updateTaskConfig(task.id, replacedPin);
      }

      await this.taskModel.updateHeartbeat(task.id);

      // Never echo a gateway token, whichever dispatch path produced the result.
      const { token: _token, ...started } = result;
      return {
        ...started,
        taskId: task.id,
        taskIdentifier: task.identifier,
      };
    } catch (error) {
      // The run never started on the requested device, so its retarget must
      // not outlive it: a later plain continuation would otherwise be routed
      // there while the task still pins its own machine.
      if (continueTopicId && topicRetarget && !runAccepted) {
        const { previous, written } = topicRetarget;
        try {
          // Only while the topic still carries this run's own write: a device or
          // directory someone set since then is newer than our snapshot.
          await this.topicModel.updateMetadata(continueTopicId, previous, {
            onlyIf: (current) => isSameTopicExecution(current, written),
          });
        } catch (restoreError) {
          log('runTask: failed to restore topic %s execution: %O', continueTopicId, restoreError);
        }
      }

      if (weSetRunning) {
        try {
          const failedTask = await this.taskModel.findById(taskId);
          if (failedTask && failedTask.status === 'running') {
            const errorText = error instanceof Error ? error.message : 'Unknown error';
            // A failed kickoff must not kill an automation task's schedule: the
            // scheduling state is not a per-run health signal. Restore the
            // resting 'scheduled' state so the next tick still fires (this is
            // the sync mirror of the async onTopicComplete error handling —
            //). Non-automation (ad-hoc / dependency) tasks keep
            // the legacy pause-for-attention behavior.
            if (failedTask.automationMode) {
              await this.taskModel.updateStatus(failedTask.id, 'scheduled', { error: errorText });
            } else {
              await this.taskModel.updateStatus(failedTask.id, 'paused', { error: errorText });
            }
          }
        } catch {
          // Rollback itself failed, ignore
        }
      }

      throw error;
    }
  }

  /**
   * Result of cascading kickoff after a task transitions to `completed`.
   * Mirrors the legacy unlock-only response so callers can keep their
   * payload shape unchanged.
   */
  static cascadeEmpty(): CascadeResult {
    return { failed: [], paused: [], started: [], pausedTasks: [], startedTasks: [] };
  }

  /**
   * After a task transitions to `completed`, find downstream tasks whose
   * dependencies are now fully met and *actually run them*.
   *
   * Why this matters: the legacy code path flipped unlocked tasks to `running`
   * in the DB but never created a topic — so they appeared running while no
   * agent execution was in flight. This method bridges the gap.
   *
   * - Honors parent `beforeIds` checkpoints by leaving such tasks `paused`.
   * - If `runTask` throws (e.g. no assignee), the task is left in `paused`
   *   with the error recorded — the same fallback used by the runner itself.
   */
  async cascadeOnCompletion(completedTaskId: string): Promise<CascadeResult> {
    return this.cascadeOnCompletionMany([completedTaskId]);
  }

  /**
   * Batched variant of {@link cascadeOnCompletion} for family-wide status
   * cascades: dependents are discovered across all completed ids in one pass,
   * so completing N tasks costs a constant number of discovery queries instead
   * of N dependency walks.
   */
  async cascadeOnCompletionMany(completedTaskIds: string[]): Promise<CascadeResult> {
    const unlocked = await this.taskModel.getUnlockedTasksForMany(completedTaskIds);
    if (unlocked.length === 0) return TaskRunnerService.cascadeEmpty();

    const result: CascadeResult = TaskRunnerService.cascadeEmpty();

    for (const task of unlocked) {
      // An archived dependent stays idle; restoring it leaves it ready to run.
      if (task.archivedAt) continue;
      if (await this.shouldHoldForCheckpoint(task)) {
        await this.taskModel.updateStatus(task.id, 'paused');
        result.paused.push(task.identifier);
        result.pausedTasks!.push({ id: task.id, identifier: task.identifier });
        continue;
      }

      try {
        await this.runTask({ taskId: task.id });
        result.started.push(task.identifier);
        result.startedTasks!.push({ id: task.id, identifier: task.identifier });
      } catch (error) {
        // Archived after discovery: the runner refused it, nothing failed.
        if (error instanceof TRPCError && error.code === 'PRECONDITION_FAILED') continue;
        const message = error instanceof Error ? error.message : 'Failed to start task';
        log('cascadeOnCompletion: runTask failed for %s: %s', task.identifier, message);
        // Best-effort: mark as paused so the user can see why it didn't run.
        try {
          await this.taskModel.updateStatus(task.id, 'paused', { error: message });
        } catch {
          /* ignore — surfaced via failed list */
        }
        result.failed.push({ error: message, id: task.id, identifier: task.identifier });
      }
    }

    return result;
  }

  private async shouldHoldForCheckpoint(task: TaskItem): Promise<boolean> {
    if (!task.parentTaskId) return false;
    const parent = await this.taskModel.findById(task.parentTaskId);
    if (!parent) return false;
    return this.taskModel.shouldPauseBeforeStart(parent, task);
  }
}

export interface CascadeResult {
  /** Tasks where kickoff threw and were marked paused with an error. */
  failed: { error: string; id?: string; identifier: string }[];
  /** Tasks held back by a parent's `beforeIds` checkpoint. */
  paused: string[];
  pausedTasks?: { id: string; identifier: string }[];
  /** Tasks that were successfully kicked off (topic created). */
  started: string[];
  startedTasks?: { id: string; identifier: string }[];
}
