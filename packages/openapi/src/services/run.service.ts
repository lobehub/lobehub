import type { AgentState } from '@lobechat/agent-runtime';
import { isGoOperation } from '@lobechat/const/operationId';
import type { AgentOperationStatus, ChatToolPayload } from '@lobechat/types';
import {
  isAgentOperationSettled,
  normalizeBuiltinToolIdentifier,
  RequestTrigger,
} from '@lobechat/types';
import { and, desc, eq, isNull, lte } from 'drizzle-orm';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { ChatGroupModel } from '@/database/models/chatGroup';
import { FileModel } from '@/database/models/file';
import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { type AgentOperationItem, agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  createAgentStateManager,
  createStreamEventManager,
} from '@/server/modules/AgentRuntime/factory';
import type { IAgentStateManager, IStreamEventManager } from '@/server/modules/AgentRuntime/types';
import { assertOperationVisibleToCaller } from '@/server/routers/lambda/_helpers/operationReadGuard';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';
import { bridgeLegacyResumeToSourceIntervention } from '@/server/routers/lambda/aiAgent/exec';
import {
  assertCanUseAgentRunConversation,
  assertCanUseOperationAgent,
} from '@/server/routers/lambda/aiAgent/guards';
import { stopPendingApprovalBatch } from '@/server/routers/lambda/aiAgent/intervention';
import { AgentService } from '@/server/services/agent';
import { AgentRuntimeService } from '@/server/services/agentRuntime';
import { AiAgentService } from '@/server/services/aiAgent';
import { startComposerRun } from '@/server/services/aiAgent/composerRun';
import { readRunAdditionalContexts } from '@/server/services/aiAgent/runContext';
import {
  listFollowUps,
  queueFollowUp,
  withdrawFollowUp,
} from '@/server/services/aiAgent/steerQueue/followUps';
import {
  ForeignLiveRunError,
  TopicStartReservationError,
} from '@/server/services/aiAgent/topicStartReservation';
import { FileService } from '@/server/services/file';
import {
  heldCalls,
  requestOfTurn,
  untilDecided,
  untilStopped,
} from '@/server/services/goAgentRuntime/turn/publicRun';
import { createHeteroTraceRecorder } from '@/server/services/heterogeneousAgent/finalizeTrace';
import { redisService } from '@/server/services/redis';

import { BaseService } from '../common/base.service';
import type { ServiceResult } from '../types';
import type {
  CancelRunResult,
  CreateRunRequest,
  CreateRunResult,
  QueueRunMessageRequest,
  QueueRunMessageResult,
  RemoveRunQueuedMessageResult,
  ReplaceRunContextRequest,
  ReplaceRunContextResult,
  ResolveRunInterventionRequest,
  ResolveRunInterventionResult,
  Run,
  RunContext,
  RunIntervention,
  RunQueuedMessage,
  RunStatus,
  RunToolCall,
  SubmitRunToolResultsRequest,
  SubmitRunToolResultsResult,
} from '../types/run.type';
import { TERMINAL_RUN_STATUSES } from '../types/run.type';
import type { ToolResultImage } from './client-tool-resume.responses';
import {
  ClientToolResumeError,
  resumeParkedClientTools,
  stopParkedClientTools,
} from './client-tool-resume.responses';
import { assertReasoningEffortLevel } from './reasoning-effort';
import { toContextFragments } from './run-context';

/** Function tools the API caller supplied and runs itself (`lobe-client-fn____<name>`). */
const CALLER_TOOL_IDENTIFIER = 'lobe-client-fn';
/** Built-in tool whose calls ask the user a question instead of asking for approval. */
const USER_INTERACTION_IDENTIFIER = 'builtin-user-interaction';
/** Stored on the parked operation's metadata when this API resumes it as a new run. */
export const CONTINUED_BY_METADATA_KEY = 'continuedByRunId';

const isCallerTool = (tool: ChatToolPayload) => tool.identifier === CALLER_TOOL_IDENTIFIER;

const isHeteroCallerToolRun = (row: AgentOperationItem) =>
  (row.metadata as Record<string, unknown> | null)?.heteroCallerTools === true;

export const toRunToolCall = (tool: ChatToolPayload): RunToolCall => ({
  arguments: tool.arguments || '{}',
  id: tool.id,
  name: isCallerTool(tool) ? tool.apiName : `${tool.identifier}____${tool.apiName}`,
});

export const toRunIntervention = (tool: ChatToolPayload): RunIntervention => ({
  id: tool.id,
  tool: {
    apiName: tool.apiName,
    arguments: tool.arguments || '{}',
    identifier: tool.identifier,
  },
  type:
    normalizeBuiltinToolIdentifier(tool.identifier) === USER_INTERACTION_IDENTIFIER
      ? 'question'
      : 'approval',
});

/** Interventions a parked state waits on; empty for any other state. */
export const pendingInterventionsOf = (
  state?: Pick<AgentState, 'pendingToolsCalling' | 'status'> | null,
) =>
  state?.status === 'waiting_for_human'
    ? ((state.pendingToolsCalling ?? []) as ChatToolPayload[])
        .filter((tool) => !isCallerTool(tool))
        .map(toRunIntervention)
    : [];

/** The caller's function calls a parked state waits on; empty for any other state. */
export const pendingCallerToolCallsOf = (
  state?: Pick<AgentState, 'pendingToolsCalling' | 'status'> | null,
) =>
  state?.status === 'waiting_for_async_tool'
    ? ((state.pendingToolsCalling ?? []) as ChatToolPayload[])
        .filter(isCallerTool)
        .map(toRunToolCall)
    : [];

/**
 * Public status of a run: the settled database row wins; while it is in
 * flight the live runtime state is fresher than the row.
 *
 * The runtime state is only saved between steps, so it still reads `idle`
 * for the whole first step (the model streaming its first reply). `started`
 * says a step has begun executing; such a run is `running`, not `queued`.
 */
export const toRunStatus = (
  rowStatus: AgentOperationStatus,
  state?: AgentState | null,
  started = false,
): RunStatus => {
  const status = isAgentOperationSettled(rowStatus) ? rowStatus : (state?.status ?? rowStatus);
  switch (status) {
    case 'idle': {
      return started ? 'running' : 'queued';
    }
    case 'waiting_for_human': {
      return 'waiting_for_human';
    }
    case 'waiting_for_async_tool': {
      return pendingCallerToolCallsOf(state).length > 0
        ? 'waiting_for_tool_results'
        : 'waiting_for_async_tool';
    }
    case 'done': {
      return 'completed';
    }
    case 'error': {
      return 'failed';
    }
    case 'interrupted': {
      return 'cancelled';
    }
    case 'abandoned': {
      return 'abandoned';
    }
    default: {
      // `running`, and `waiting_for_client` (a device runs the model call).
      return 'running';
    }
  }
};

const toRunError = (error: unknown): Run['error'] => {
  if (!error) return null;
  if (typeof error === 'string') return { message: error, type: null };
  if (typeof error !== 'object') return { message: String(error), type: null };
  const record = error as Record<string, unknown>;
  const body = record.body as Record<string, any> | undefined;
  const message = [record.message, body?.error?.message, body?.message, record.errorType].find(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  const type = [record.type, record.errorType, record.name].find(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  return { message: message ?? type ?? 'Run failed', type: type ?? null };
};

const iso = (value?: Date | string | null) =>
  value ? (value instanceof Date ? value : new Date(value)).toISOString() : null;

export interface RunRestServiceOptions {
  apiKeyId?: string;
  /** The run event journal; defaults to the deployment's stream event store. */
  journal?: Pick<IStreamEventManager, 'getStreamHistory'>;
  oauthClientId?: string;
  /** Defaults to the deployment's runtime state store (Redis, or in-memory). */
  stateManager?: IAgentStateManager;
}

/** Journal events written before any step runs; anything else means one has started. */
const PRE_START_EVENT_TYPES = new Set<string>(['agent_runtime_init']);

/**
 * Agent runs REST service.
 *
 * A run is one agent operation (`agent_operations` row + its live runtime
 * state). Starting, cancelling and resuming go through the same services the
 * app's composer and the `aiAgent.*` tRPC procedures use; this layer maps them
 * to a stable public shape and decides who may ask.
 */
const TIMING_SLACK_MS = 24 * 60 * 60 * 1000;
const TIMING_KEYS = ['clientReceivedAt', 'computeFinishedAt', 'computeStartedAt'] as const;

const timingsWithinRun = (
  timings: Partial<Record<(typeof TIMING_KEYS)[number], string>> | undefined,
  runStartedAt: Date | string,
  now: number,
) => {
  if (!timings) return {};
  const from = new Date(runStartedAt).getTime() - TIMING_SLACK_MS;
  const to = now + TIMING_SLACK_MS;
  return Object.fromEntries(
    TIMING_KEYS.flatMap((key) => {
      const value = timings[key];
      const at = value ? Date.parse(value) : Number.NaN;
      return Number.isFinite(at) && at >= from && at <= to ? [[key, value!]] : [];
    }),
  );
};

export class RunRestService extends BaseService {
  private readonly stateManager: IAgentStateManager;
  private journal?: Pick<IStreamEventManager, 'getStreamHistory'>;
  private readonly apiKeyId?: string;
  private readonly oauthClientId?: string;

  constructor(
    db: LobeChatDatabase,
    userId: string | null,
    workspaceId?: string,
    options: RunRestServiceOptions = {},
  ) {
    super(db, userId, workspaceId);
    this.stateManager = options.stateManager ?? createAgentStateManager();
    this.journal = options.journal;
    this.apiKeyId = options.apiKeyId;
    this.oauthClientId = options.oauthClientId;
  }

  private aiAgentService() {
    return new AiAgentService(this.db, this.userId, { workspaceId: this.workspaceId });
  }

  // ==================== Access ====================

  /**
   * The run row, when the caller may see it in the workspace the request acts
   * in. Ids are not bearer tokens: anything else is a 404, so the API does not
   * confirm which runs exist.
   */
  async requireRun(id: string): Promise<AgentOperationItem> {
    await assertOperationVisibleToCaller({
      db: this.db,
      operationId: id,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
    const [row] = await this.db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, id))
      .limit(1);
    // A run belongs to exactly one scope: the personal space or one workspace.
    if (!row || (row.workspaceId ?? undefined) !== this.workspaceId) {
      throw this.createNotFoundError('Run not found');
    }
    return row;
  }

  /** {@link requireRun}, plus `use` access to the run's agent for writes. */
  private async requireWritableRun(id: string) {
    const row = await this.requireRun(id);
    await assertCanUseOperationAgent({
      db: this.db,
      operationId: id,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
    return row;
  }

  /** The live state of a run. Of one on the Go engine, only what it waits for. */
  async loadState(row: AgentOperationItem): Promise<AgentState | null> {
    if (!isGoOperation(row.id)) {
      return this.stateManager.loadAgentState(row.id).catch(() => null);
    }
    if (row.status !== 'waiting_for_human') return null;
    const held = await heldCalls(this.db, row);
    return {
      pendingToolMessageIds: Object.fromEntries(
        held.map(({ call, messageId }) => [call.id, messageId]),
      ),
      pendingToolsCalling: held.map(({ call }) => call),
      // Every call is decided, so the run is about to go on.
      status: held.length > 0 ? row.status : 'running',
    } as AgentState;
  }

  /**
   * Public status of a run row and its state. A state still `idle` behind a
   * started row is either waiting for its first step or inside it; the
   * journal tells which, as every step publishes `step_start` before it runs.
   */
  async resolveStatus(row: AgentOperationItem, state: AgentState | null): Promise<RunStatus> {
    const status = toRunStatus(row.status, state);
    if (status !== 'queued' || row.status === 'idle') return status;
    if (row.metadata?.turn) return toRunStatus(row.status, state, true);
    return toRunStatus(row.status, state, await this.hasStartedStep(row.id));
  }

  private async hasStartedStep(id: string): Promise<boolean> {
    this.journal ??= createStreamEventManager();
    const [latest] = await this.journal.getStreamHistory(id, 1).catch(() => []);
    return !!latest && !PRE_START_EVENT_TYPES.has(latest.type);
  }

  // ==================== Create ====================

  // Mirrors the turn setup's pick (topic pin, then agent): a level checked against another
  // model would pass here and be ignored at run time.
  private async runModelOf(
    agentId: string,
    topic: { model: string | null; provider: string | null } | null | undefined,
  ) {
    if (topic?.model && topic.provider) return { model: topic.model, provider: topic.provider };
    const config = await new AgentService(this.db, this.userId, this.workspaceId).getAgentConfig(
      agentId,
    );
    if (!config?.model || !config.provider) throw this.createNotFoundError('Agent not found');
    return { model: config.model, provider: config.provider };
  }

  async createRun(input: CreateRunRequest): ServiceResult<CreateRunResult> {
    const permission = await this.resolveOperationPermission(
      'MESSAGE_CREATE',
      input.topicId ? { targetTopicId: input.topicId } : undefined,
    );
    if (!permission.isPermitted) {
      throw this.createAuthorizationError(permission.message || 'No permission to start runs');
    }

    const supervisorId = input.groupId
      ? await this.resolveGroupSupervisor(input.groupId, input.agentId)
      : undefined;
    const agentId = supervisorId ?? input.agentId!;

    await assertCanUseWorkspaceAgent({
      agentId,
      db: this.db,
      groupId: input.groupId,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });

    const topic = input.topicId
      ? await new TopicModel(this.db, this.userId, this.workspaceId).findById(input.topicId)
      : undefined;
    if (input.topicId) {
      if (!topic) throw this.createNotFoundError('Topic not found');
      if (input.groupId && topic.groupId !== input.groupId) {
        throw this.createConflictError('The conversation does not belong to this group');
      }
      await assertCanUseAgentRunConversation({
        db: this.db,
        topicId: input.topicId,
        userId: this.userId,
        workspaceId: this.workspaceId,
      });
    }

    if (input.model) {
      const allowed = await this.resolveOperationPermission('AI_MODEL_INVOKE', {
        targetModelId: input.model,
      });
      if (!allowed.isPermitted) {
        throw this.createAuthorizationError(allowed.message || 'Not allowed to use this model');
      }
    }
    const modelOverride = input.model ? { model: input.model, provider: input.provider } : {};

    if (input.reasoningEffort) {
      await assertReasoningEffortLevel(
        { db: this.db, userId: this.userId, workspaceId: this.workspaceId },
        input.model && input.provider
          ? { model: input.model, provider: input.provider }
          : await this.runModelOf(agentId, topic),
        input.reasoningEffort,
      );
    }

    if (input.fileIds?.length) {
      const accessible = await new FileModel(this.db, this.userId, this.workspaceId).findByIds(
        input.fileIds,
      );
      if (accessible.length !== new Set(input.fileIds).size) {
        throw this.createAuthorizationError('One or more attachments are unavailable');
      }
    }

    const aiAgentService = this.aiAgentService();

    if (input.scheduledAt) {
      const scheduled = await aiAgentService.scheduleAgentRun({
        agentId,
        fileIds: input.fileIds,
        groupId: input.groupId,
        ...modelOverride,
        prompt: input.input,
        runAt: input.scheduledAt,
      });
      return {
        id: null,
        scheduledAt: scheduled.runAt,
        status: 'scheduled',
        topicId: scheduled.topicId,
        userMessageId: null,
      };
    }

    const fileIds = input.fileIds?.length ? { fileIds: input.fileIds } : {};
    let result: {
      error?: string;
      operationId: string;
      success?: boolean;
      topicId: string;
      userMessageId?: string;
    };
    try {
      result =
        supervisorId && input.groupId
          ? await aiAgentService.execGroupAgent({
              agentId: supervisorId,
              apiKeyId: this.apiKeyId,
              oauthClientId: this.oauthClientId,
              ...fileIds,
              groupId: input.groupId,
              message: input.input,
              topicId: input.topicId,
            })
          : await aiAgentService.execAgent({
              agentId,
              apiKeyId: this.apiKeyId,
              oauthClientId: this.oauthClientId,
              appContext: input.topicId ? { topicId: input.topicId } : undefined,
              ...(input.builtinTools && { builtinTools: input.builtinTools }),
              ...fileIds,
              ...modelOverride,
              ...(input.reasoningEffort && {
                chatConfigOverride: { reasoningEffort: input.reasoningEffort },
              }),
              ...(input.toolChoice && {
                toolChoice:
                  typeof input.toolChoice === 'object'
                    ? {
                        function: {
                          name: `${CALLER_TOOL_IDENTIFIER}____${input.toolChoice.name}`,
                        },
                        type: 'function' as const,
                      }
                    : input.toolChoice,
              }),
              ...(input.runtimePrompt === 'none' && {
                exclusivePluginIds: [],
                runtimePrompt: 'none' as const,
              }),
              // Always set on an API run, even empty: it is what lets the run's
              // context be replaced while it is live.
              additionalContexts: toContextFragments(input.contexts ?? []),
              functionTools: input.tools?.length
                ? input.tools.map(({ description, name, parameters }) => ({
                    description,
                    name,
                    parameters,
                  }))
                : undefined,
              prompt: input.input,
              trigger: RequestTrigger.Api,
              userInterventionConfig: {
                approvalMode: input.approvalMode ?? 'headless',
                ...(input.allowList ? { allowList: input.allowList } : {}),
              },
            });
    } catch (error) {
      if (error instanceof ForeignLiveRunError || error instanceof TopicStartReservationError) {
        throw this.createConflictError(
          'The conversation is busy with another run; wait until it finishes or queue a message on it.',
        );
      }
      throw error;
    }

    if (result.success === false) {
      throw this.createBusinessError(result.error || 'The agent could not start the run');
    }

    if (input.metadata && Object.keys(input.metadata).length > 0) {
      try {
        await new AgentOperationModel(this.db, this.userId, this.workspaceId).mergeMetadata(
          result.operationId,
          { client: input.metadata },
        );
      } catch (error) {
        this.log('error', 'Run metadata could not be written', {
          error: String(error),
          operationId: result.operationId,
        });
      }
    }

    this.log('info', 'Run started', {
      group: !!supervisorId,
      operationId: result.operationId,
      topicId: result.topicId,
    });
    return {
      id: result.operationId,
      scheduledAt: null,
      status: 'queued',
      topicId: result.topicId,
      userMessageId: result.userMessageId ?? null,
    };
  }

  private async resolveGroupSupervisor(groupId: string, agentId?: string): Promise<string> {
    const groupModel = new ChatGroupModel(this.db, this.userId, this.workspaceId);
    if (!(await groupModel.findById(groupId))) throw this.createNotFoundError('Group not found');

    if (agentId) {
      const members = await groupModel.getGroupAgents(groupId);
      if (!members.some((member) => member.agentId === agentId)) {
        throw this.createConflictError('agentId is not a member of this group');
      }
    }

    const supervisorId = await groupModel.getSupervisorAgentId(groupId);
    // Only a supervisor orchestrates a group turn; no fallback to a member.
    if (!supervisorId) throw this.createConflictError('This group has no supervisor agent');
    return supervisorId;
  }

  // ==================== Read ====================

  async getRun(id: string): ServiceResult<Run> {
    const row = await this.requireRun(id);
    return this.toRun(row, await this.loadState(row));
  }

  /** The run plus the interventions it waits on, read together for the event stream. */
  async snapshot(id: string): Promise<{ interventions: RunIntervention[]; run: Run }> {
    const row = await this.requireRun(id);
    const state = await this.loadState(row);
    return { interventions: pendingInterventionsOf(state), run: await this.toRun(row, state) };
  }

  /** Public shape of a run row, overlaid with its live runtime state. */
  private async heteroPendingCalls(row: AgentOperationItem): Promise<RunToolCall[]> {
    if (!isHeteroCallerToolRun(row) || isAgentOperationSettled(row.status)) return [];
    const calls = await redisService.heteroCallerTools.list(row.id);
    return calls.map(({ arguments: args, id, name }) => ({ arguments: args, id, name }));
  }

  async toRun(row: AgentOperationItem, state: AgentState | null): Promise<Run> {
    const heteroPending = await this.heteroPendingCalls(row);
    const status =
      heteroPending.length > 0 ? 'waiting_for_tool_results' : await this.resolveStatus(row, state);
    const tokens = state?.usage?.llm?.tokens;
    const continuedBy = row.metadata?.[CONTINUED_BY_METADATA_KEY];

    return {
      agentId: row.agentId ?? null,
      completedAt: iso(row.completedAt),
      completionReason: row.completionReason ?? null,
      continuedByRunId: typeof continuedBy === 'string' ? continuedBy : null,
      cost: {
        currency: row.currency ?? 'USD',
        total: row.totalCost ?? state?.cost?.total ?? null,
      },
      createdAt: iso(row.createdAt)!,
      error: status === 'failed' ? toRunError(row.error ?? state?.error) : null,
      groupId: row.chatGroupId ?? null,
      id: row.id,
      maxSteps: row.maxSteps ?? state?.maxSteps ?? null,
      model: row.model ?? null,
      parentRunId: row.parentOperationId ?? null,
      pendingInterventionCount:
        status === 'waiting_for_human' ? pendingInterventionsOf(state).length : 0,
      pendingToolCalls:
        heteroPending.length > 0
          ? heteroPending
          : status === 'waiting_for_tool_results'
            ? pendingCallerToolCallsOf(state)
            : [],
      provider: row.provider ?? null,
      result: status === 'completed' ? await this.findResult(row) : null,
      startedAt: iso(row.startedAt),
      status,
      stepCount: state?.usage?.llm?.apiCalls ?? row.llmCalls ?? 0,
      taskId: row.taskId ?? null,
      threadId: row.threadId ?? null,
      topicId: row.topicId ?? null,
      trigger: row.trigger ?? null,
      usage: {
        cachedInputTokens: tokens?.cachedInput ?? null,
        inputTokens: row.totalInputTokens ?? tokens?.input ?? 0,
        llmCalls: row.llmCalls ?? state?.usage?.llm?.apiCalls ?? 0,
        outputTokens: row.totalOutputTokens ?? tokens?.output ?? 0,
        toolCalls: row.toolCalls ?? state?.usage?.tools?.totalCalls ?? 0,
        totalTokens: row.totalTokens ?? tokens?.total ?? 0,
      },
    };
  }

  /**
   * The last assistant reply the run wrote in its conversation: the newest one
   * up to the run's completion. No lower bound — the operation row is written
   * after the turn's first messages, so its `createdAt` cannot fence them.
   */
  async findResult(row: AgentOperationItem): Promise<Run['result']> {
    if (!row.topicId) return null;
    const [message] = await this.db
      .select({ content: messages.content, id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.topicId, row.topicId),
          row.threadId ? eq(messages.threadId, row.threadId) : isNull(messages.threadId),
          eq(messages.role, 'assistant'),
          ...(row.completedAt ? [lte(messages.createdAt, row.completedAt)] : []),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(1);
    return message ? { content: message.content ?? null, messageId: message.id } : null;
  }

  // ==================== Cancel ====================

  async cancelRun(id: string): ServiceResult<CancelRunResult> {
    // interruptTask also handles Go operations through the authenticated host.
    const row = await this.requireWritableRun(id);
    const state = await this.loadState(row);
    const status = await this.resolveStatus(row, state);
    if (TERMINAL_RUN_STATUSES.includes(status)) return { cancelled: false, id, status };

    const aiAgentService = this.aiAgentService();
    const batch = state?.pendingApprovalBatch;
    const toolMessageIds = Object.values(state?.pendingToolMessageIds ?? {});
    const parkedOnApproval =
      status === 'waiting_for_human' && !!batch && !!row.topicId && toolMessageIds.length > 0;
    this.log('info', 'Cancelling run', {
      operationId: id,
      path: parkedOnApproval ? 'stopPendingApproval' : 'interrupt',
      status,
    });
    if (parkedOnApproval) {
      // A parked run has no loop left to observe an interrupt flag: settle its
      // pending tool rows and end it, as the app's "stop" on an approval does.
      await stopPendingApprovalBatch(
        {
          aiAgentService,
          messageModel: new MessageModel(this.db, this.userId, this.workspaceId),
          serverDB: this.db,
          userId: this.userId,
          workspaceId: this.workspaceId,
        },
        { batchId: batch!.id, operationId: id, toolMessageIds, topicId: row.topicId! },
      );
    } else {
      const stopped =
        status === 'waiting_for_tool_results' && row.topicId
          ? await stopParkedClientTools({
              agentRuntimeService: new AgentRuntimeService(this.db, this.userId, {
                workspaceId: this.workspaceId,
              }),
              db: this.db,
              operationId: id,
              topicId: row.topicId,
              userId: row.userId,
              workspaceId: this.workspaceId,
            })
          : undefined;
      if (!stopped) {
        const result = await aiAgentService.interruptTask({
          operationId: id,
          topicId: row.topicId ?? undefined,
        });
        if (!result.success) {
          throw this.createConflictError('The run could not be cancelled; try again.');
        }
        if (isGoOperation(id) && status === 'waiting_for_human') await untilStopped(this.db, id);
      }
      if (isHeteroCallerToolRun(row)) await redisService.heteroCallerTools.clear(id);
    }

    return { cancelled: true, id, status: 'cancelled' };
  }

  // ==================== Interventions ====================

  async listInterventions(id: string): ServiceResult<{ items: RunIntervention[] }> {
    const row = await this.requireRun(id);
    return { items: pendingInterventionsOf(await this.loadState(row)) };
  }

  async resolveIntervention(
    id: string,
    interventionId: string,
    body: ResolveRunInterventionRequest,
  ): ServiceResult<ResolveRunInterventionResult> {
    const row = await this.requireWritableRun(id);
    let state = await this.loadState(row);
    const intervention = pendingInterventionsOf(state).find((item) => item.id === interventionId);
    if (!intervention || !row.topicId) {
      throw this.createNotFoundError('No pending intervention with this id on the run');
    }
    if (
      (body.action === 'answer' || body.action === 'skip') !==
      (intervention.type === 'question')
    ) {
      throw this.createValidationError(
        intervention.type === 'question'
          ? 'This intervention is a question: answer or skip it'
          : 'This intervention is an approval: approve or reject it',
      );
    }

    const messageModel = new MessageModel(this.db, this.userId, this.workspaceId);
    const toolMessageId =
      state?.pendingToolMessageIds?.[interventionId] ??
      (await messageModel.findToolMessageIdByToolCallId(interventionId));
    if (!toolMessageId) throw this.createNotFoundError('The pending tool call has no message');

    await assertCanUseAgentRunConversation({
      db: this.db,
      messageIds: [toolMessageId],
      topicId: row.topicId,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });

    const resume =
      body.action === 'approve' || body.action === 'reject'
        ? {
            resumeApproval: {
              decision:
                body.action === 'approve'
                  ? ('approved' as const)
                  : body.continue
                    ? ('rejected_continue' as const)
                    : ('rejected' as const),
              parentMessageId: toolMessageId,
              ...(body.action === 'reject' && body.reason ? { rejectionReason: body.reason } : {}),
              toolCallId: interventionId,
            },
          }
        : {
            resumeToolResult: {
              content: body.action === 'answer' ? body.content : '',
              outcome: body.action === 'answer' ? ('submitted' as const) : ('skipped' as const),
              parentMessageId: toolMessageId,
              ...(body.action === 'answer' && body.answers
                ? { pluginState: { askUserAnswers: body.answers } }
                : {}),
              ...(body.action === 'skip' && body.reason ? { rejectionReason: body.reason } : {}),
              toolCallId: interventionId,
            },
          };

    if (isGoOperation(id)) state = { ...state!, ...(await requestOfTurn(row)) };
    const aiAgentService = this.aiAgentService();
    const dispatchContext = {
      aiAgentService,
      serverDB: this.db,
      userId: this.userId,
      workspaceId: this.workspaceId,
    };
    // The continuation is a new run and must start with this run's context:
    // the message-row resume is handed it directly; a durable continuation
    // reads it from the run it continues (`readRunAdditionalContexts`), so it
    // is pinned under this run's id first. Both before the continuation can
    // make its first model call.
    const inheritedContexts = await readRunAdditionalContexts(id, state);
    if (
      inheritedContexts?.length &&
      !(await redisService.agentRunContext.set(id, inheritedContexts))
    ) {
      this.log('warn', 'Run context not pinned for a durable continuation', { operationId: id });
    }

    // Cloud resolves the durable intervention row first; OSS falls through to
    // the message-row resume the app uses.
    const continuation =
      (await bridgeLegacyResumeToSourceIntervention(
        { messageModel, parentMessageId: toolMessageId, ...resume },
        dispatchContext,
      )) ??
      (await startComposerRun(
        {
          aiAgentService,
          apiKeyId: this.apiKeyId,
          oauthClientId: this.oauthClientId,
          db: this.db,
          userId: this.userId,
          workspaceId: this.workspaceId,
        },
        {
          agentId: row.agentId ?? undefined,
          appContext: {
            groupId: row.chatGroupId ?? undefined,
            threadId: row.threadId ?? undefined,
            topicId: row.topicId,
          },
          ...(inheritedContexts && { additionalContexts: inheritedContexts }),
          parentMessageId: toolMessageId,
          prompt: '',
          trigger: RequestTrigger.Api,
          // The continuation handles its tool calls the way the parked run did.
          userInterventionConfig:
            state?.principal?.policy?.userIntervention ?? state?.userInterventionConfig,
          ...resume,
        },
      ));

    if (!continuation?.operationId) {
      throw this.createBusinessError('The run could not be resumed');
    }
    // On the Go engine the run itself goes on. One that names itself as the next would send whoever
    // follows that link in circles.
    if (continuation.operationId === id) await untilDecided(this.db, toolMessageId);
    else
      await new AgentOperationModel(this.db, this.userId, this.workspaceId).mergeMetadata(id, {
        [CONTINUED_BY_METADATA_KEY]: continuation.operationId,
      });
    this.log('info', 'Intervention resolved', {
      action: body.action,
      continuedByRunId: continuation.operationId,
      operationId: id,
    });

    return { continuedByRunId: continuation.operationId, interventionId };
  }

  // ==================== Client tool results ====================

  async submitToolResults(
    id: string,
    body: SubmitRunToolResultsRequest,
  ): ServiceResult<SubmitRunToolResultsResult> {
    const row = await this.requireWritableRun(id);
    const notWaiting = () =>
      this.createConflictError('The run is not waiting for results of your tools');
    if (isHeteroCallerToolRun(row)) return this.submitHeteroToolResults(row, body, notWaiting);
    // The Go engine starts no run with tools of its caller.
    if (!row.topicId || isGoOperation(id)) throw notWaiting();
    const images = await this.resolveToolResultImages(body.results);
    let resumed: Awaited<ReturnType<typeof resumeParkedClientTools>>;
    try {
      resumed = await resumeParkedClientTools({
        agentRuntimeService: new AgentRuntimeService(this.db, this.userId, {
          workspaceId: this.workspaceId,
        }),
        // Only once these results are accepted and claimed — a rejected or late
        // delivery must not replace a newer context — and before the resume, so
        // its next model call already reads the state these tools left behind.
        beforeResume: body.contexts ? () => this.storeContexts(id, body.contexts!) : undefined,
        db: this.db,
        operationId: id,
        outputs: body.results.map(({ callId, output }) => ({
          call_id: callId,
          images: images.get(callId),
          output,
          type: 'function_call_output' as const,
        })),
        resumeInBackground: true,
        topicId: row.topicId,
        userId: row.userId,
        workspaceId: this.workspaceId,
      });
    } catch (error) {
      // The caller sent results that do not answer the pending calls, or a
      // retry after another delivery already resumed the run.
      if (error instanceof ClientToolResumeError) {
        throw error.reason === 'already_submitted'
          ? this.createConflictError(error.message)
          : this.createValidationError(error.message);
      }
      throw error;
    }
    if (!resumed) throw notWaiting();
    this.log('info', 'Tool results accepted', {
      held: !!resumed.held,
      operationId: id,
    });

    return { callIds: resumed.callIds, id, state: resumed.held ? 'held' : 'resumed' };
  }

  /**
   * The images each result carries, as the tool message's `pluginState.images`
   * (what a vision model is shown with a tool result). Checked before the run's
   * park is claimed, so an image the caller cannot use refuses the delivery
   * instead of resuming the run without it.
   */
  private async resolveToolResultImages(
    results: SubmitRunToolResultsRequest['results'],
  ): Promise<Map<string, ToolResultImage[]>> {
    const ids = [...new Set(results.flatMap((result) => result.fileIds ?? []))];
    if (ids.length === 0) return new Map();

    const rows = await new FileModel(this.db, this.userId, this.workspaceId).findByIds(ids);
    if (rows.length !== ids.length) {
      throw this.createAuthorizationError('One or more attachments are unavailable');
    }
    const notImage = rows.find((row) => !row.fileType.startsWith('image/'));
    if (notImage) {
      throw this.createValidationError(
        `Only images can be attached to a tool result; ${notImage.name} is ${notImage.fileType}`,
      );
    }

    const fileService = new FileService(this.db, this.userId, this.workspaceId);
    const byId = new Map(
      await Promise.all(
        rows.map(
          async (row) =>
            [
              row.id,
              {
                fileId: row.id,
                mediaType: row.fileType,
                name: row.name,
                url: await fileService.getFileAccessUrl({ id: row.id, url: row.url }),
              },
            ] as const,
        ),
      ),
    );
    return new Map(
      results
        .filter((result) => result.fileIds?.length)
        .map((result) => [result.callId, result.fileIds!.map((id) => byId.get(id)!)]),
    );
  }

  // ==================== Context ====================

  private runFinishedConflict() {
    return this.createConflictError('The run has finished; start a new run with its context');
  }

  private heteroContextConflict() {
    return this.createConflictError(
      'Agents on an external runtime cannot replace contexts while the run is live',
    );
  }

  // An external runtime holds each call open in its own process: a result goes
  // straight to it over the run stream, and the run keeps going on its own.
  private async submitHeteroToolResults(
    row: AgentOperationItem,
    body: SubmitRunToolResultsRequest,
    notWaiting: () => Error,
  ): Promise<SubmitRunToolResultsResult> {
    if (isAgentOperationSettled(row.status)) throw notWaiting();
    if (body.contexts) throw this.heteroContextConflict();
    const pending = new Map(
      (await redisService.heteroCallerTools.list(row.id)).map((call) => [call.id, call]),
    );
    if (pending.size === 0) throw notWaiting();
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const { callId } of body.results) (seen.has(callId) ? repeated : seen).add(callId);
    if (repeated.size > 0) {
      throw this.createValidationError(`Each call takes one result: ${[...repeated].join(', ')}`);
    }
    const unknown = body.results.filter((r) => !pending.has(r.callId)).map((r) => r.callId);
    if (unknown.length > 0) {
      throw this.createValidationError(
        `The run is not waiting on these calls: ${unknown.join(', ')}`,
      );
    }

    const images = await this.resolveToolResultImages(body.results);
    const taken = new Set(
      await redisService.heteroCallerTools.take(
        row.id,
        body.results.map((r) => r.callId),
      ),
    );
    if (taken.size === 0) throw this.createConflictError('These results were already submitted');

    const stream = createStreamEventManager();
    const delivered = new Set<string>();
    try {
      for (const result of body.results) {
        if (!taken.has(result.callId)) continue;
        const resultImages = images.get(result.callId);
        await stream.publishStreamEvent(row.id, {
          data: {
            ...(resultImages?.length && {
              images: resultImages.map(({ mediaType, url }) => ({ mimeType: mediaType, url })),
            }),
            output: result.output,
            toolCallId: result.callId,
          },
          stepIndex: 0,
          type: 'caller_tool_response',
        });
        delivered.add(result.callId);
      }
    } catch (error) {
      const undelivered = [...taken]
        .filter((id) => !delivered.has(id))
        .map((id) => pending.get(id)!);
      await redisService.heteroCallerTools.restore(row.id, undelivered).catch((restoreError) => {
        this.log('error', 'Undelivered tool results could not be reopened', {
          callIds: undelivered.map((call) => call.id),
          error: String(restoreError),
          operationId: row.id,
        });
      });
      throw error;
    } finally {
      await this.recordDeliveredToolTimings(row, body.results, delivered);
    }
    this.log('info', 'Tool results handed to external runtime', {
      callIds: [...taken],
      operationId: row.id,
    });
    return { callIds: [...taken], id: row.id, state: 'resumed' };
  }

  private async recordDeliveredToolTimings(
    row: AgentOperationItem,
    results: SubmitRunToolResultsRequest['results'],
    delivered: Set<string>,
  ) {
    if (delivered.size === 0) return;
    const now = Date.now();
    const submittedAt = new Date(now).toISOString();
    try {
      await createHeteroTraceRecorder().recordCallerToolTimings(
        row.id,
        results
          .filter((result) => delivered.has(result.callId))
          .map(({ callId, timings }) => ({
            callId,
            ...timingsWithinRun(timings, row.startedAt ?? row.createdAt, now),
            submittedAt,
          })),
      );
    } catch (error) {
      this.log('error', 'Tool result timings could not be recorded', {
        error: String(error),
        operationId: row.id,
      });
    }
  }

  /**
   * Replace the contexts of a live run; its next model call reads them. A
   * settled run has no next call, so a replacement there is a conflict rather
   * than a silent no-op.
   */
  async replaceContext(
    id: string,
    body: ReplaceRunContextRequest,
  ): ServiceResult<ReplaceRunContextResult> {
    const row = await this.requireWritableRun(id);
    if (isAgentOperationSettled(row.status)) {
      throw this.runFinishedConflict();
    }
    if (isHeteroCallerToolRun(row)) throw this.heteroContextConflict();
    if (row.chatGroupId) throw this.createConflictError('Contexts are not supported on group runs');
    await this.storeContexts(id, body.contexts);
    // The Go engine ends a run on its own, and dropped what was stored for it when it did.
    if (isGoOperation(id) && isAgentOperationSettled((await this.requireRun(id)).status)) {
      await redisService.agentRunContext.discard(id);
      throw this.runFinishedConflict();
    }
    this.log('info', 'Run context replaced', { count: body.contexts.length, operationId: id });
    return { id, state: 'next_call' };
  }

  private async storeContexts(id: string, contexts: RunContext[]) {
    if (await redisService.agentRunContext.set(id, toContextFragments(contexts))) return;
    // Nothing is stored, so the run keeps reading its previous context: say so
    // instead of answering as if the replacement landed.
    throw Object.assign(new Error('The run context cannot be stored right now; retry'), {
      code: 'SERVICE_UNAVAILABLE',
      name: 'TRPCError',
    });
  }

  // ==================== Queued messages ====================

  private queueScope(row: AgentOperationItem) {
    if (!row.topicId) throw this.createConflictError('The run has no conversation to queue into');
    return { threadId: row.threadId ?? null, topicId: row.topicId, userId: this.userId };
  }

  async queueMessage(
    id: string,
    body: QueueRunMessageRequest,
  ): ServiceResult<QueueRunMessageResult> {
    const row = await this.requireWritableRun(id);
    const scope = this.queueScope(row);
    await assertCanUseAgentRunConversation({
      db: this.db,
      topicId: scope.topicId,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });

    const result = await queueFollowUp(
      { db: this.db, userId: this.userId, workspaceId: this.workspaceId },
      {
        id: body.id,
        request: {
          agentId: row.agentId ?? undefined,
          appContext: {
            groupId: row.chatGroupId ?? undefined,
            threadId: row.threadId ?? undefined,
            topicId: scope.topicId,
          },
          ...(body.fileIds?.length ? { fileIds: body.fileIds } : {}),
          prompt: body.content,
          trigger: RequestTrigger.Api,
        },
        // Only behind this run: another live run in the conversation is not it.
        behindOperationId: id,
        scope,
      },
    );

    if (!result.queued) {
      throw result.reason === 'idle'
        ? this.createConflictError(
            'The run is not running anymore, or another run now drives its conversation; start a new run instead.',
          )
        : this.createConflictError(
            result.reason === 'full'
              ? 'Too many messages are queued behind this run'
              : 'The message could not be queued; retry with the same id',
          );
    }
    return { id: result.id, length: result.length, state: result.state };
  }

  async listQueuedMessages(id: string): ServiceResult<{ items: RunQueuedMessage[] }> {
    const row = await this.requireRun(id);
    const items = await listFollowUps({ db: this.db }, this.queueScope(row));
    return {
      items: items.map((item) => ({
        content: item.prompt,
        createdAt: new Date(item.createdAt).toISOString(),
        delivering: item.delivering,
        fileIds: item.fileIds ?? [],
        id: item.id,
      })),
    };
  }

  async removeQueuedMessage(
    id: string,
    messageId: string,
  ): ServiceResult<RemoveRunQueuedMessageResult> {
    const row = await this.requireWritableRun(id);
    const { removed, state } = await withdrawFollowUp(
      { db: this.db, workspaceId: this.workspaceId },
      this.queueScope(row),
      messageId,
    );
    return { id: messageId, removed, state };
  }
}
