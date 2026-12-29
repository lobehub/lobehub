import {
  ABORTED_TOOL_CONTENT,
  type AgentState,
  resolveRunRootAgentId,
  type ToolRunContext,
  type ToolRunExecution,
  type ToolRunResult,
  UsageCounter,
} from '@lobechat/agent-runtime';
import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';
import { builtinTools } from '@lobechat/builtin-tools';
import type { LobeToolManifest } from '@lobechat/context-engine';
import type { ExecuteToolRequest } from '@lobechat/proto/loop/host';
import {
  type ChatToolPayload,
  RequestTrigger,
  type SerializedAgentHook,
  type StepContextTodoItem,
} from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';

import { MessageModel } from '@/database/models/message';
import type { LobeChatDatabase } from '@/database/type';
import { ServerToolTransport } from '@/server/modules/AgentRuntime/adapters/ServerToolTransport';
import type { RuntimeExecutorContext } from '@/server/modules/AgentRuntime/context';
import {
  archiveRuntimeToolResult,
  TOOL_MAX_RETRIES,
} from '@/server/modules/AgentRuntime/executorHelpers';
import { createEvalConnectorHook } from '@/server/services/agentRuntime/AgentRuntimeService/evalConnectorHook';
import { createEvalToolGateHook } from '@/server/services/agentRuntime/AgentRuntimeService/evalToolGateHook';
import { type HookDispatcher, hookDispatcher } from '@/server/services/agentRuntime/hooks';
import { mcpService } from '@/server/services/mcp';
import { ToolExecutionService } from '@/server/services/toolExecution';
import { BuiltinToolsExecutor } from '@/server/services/toolExecution/builtin';
import type { McpInteraction, ToolExecutionContext } from '@/server/services/toolExecution/types';

import { childKey } from '../identity';
import type { ChildLauncher } from './children';
import type { HostOperation } from './operation';
import type { ToolRunFacts, ToolStepFacts } from './runtime';
import { captureToolRow, type ToolRowChanges } from './toolRow';

export interface ToolCall {
  /** Set when the call goes on after the user answered or the wait ended. */
  answered?:
    | {
        continuation: NonNullable<ToolExecutionContext['mcpContinuation']>;
        deadline: number;
        /** The definition with its connection resolved again. */
        manifest: LobeToolManifest;
      }
    | { result: ToolRunResult };
  children: ChildLauncher;
  /** The hooks before the call already let an earlier try through. */
  cleared?: boolean;
  db: LobeChatDatabase;
  interaction?: McpInteraction;
  operation: HostOperation;
  request: ExecuteToolRequest;
  run: ToolRunFacts;
  signal: AbortSignal;
  step: ToolStepFacts;
}

export interface ToolRunReply {
  /** The call was stopped. The result is the real one if the tool still gave it. */
  aborted?: boolean;
  attempts: number;
  cost?: number;
  result: ToolRunResult;
  /** A hook withheld the result after the run. */
  resultBlocked?: boolean;
  /** Hooks and the archive have not seen this failure. The call is made again. */
  retry?: boolean;
  row: ToolRowChanges;
}

class RetryableFailure extends Error {
  constructor(readonly result: ToolRunResult) {
    super('Tool asked for another try');
  }
}

const isRetry = ({ error, success }: ToolRunResult) =>
  !success && isRecord(error) && error.kind === 'retry';

const builtinManifest = (identifier: string) =>
  builtinTools.find((tool) => tool.identifier === identifier)?.manifest as
    LobeToolManifest | undefined;

const durableHooks = ({ metadata }: HostOperation) =>
  Array.isArray(metadata?._hooks) ? (metadata._hooks as SerializedAgentHook[]) : undefined;

/** The previous engine's state, as far as its tool transport reads it. */
export function toolState(call: Pick<ToolCall, 'operation' | 'run' | 'step'>): AgentState {
  const { operation, run, step } = call;
  const { appContext } = operation;
  const activated = step.activatedToolIds ?? [];

  return {
    activatedStepTools: activated.map((id) => ({
      activatedAtStep: 0,
      id,
      source: 'discovery' as const,
    })),
    binding: { ...run.binding, ...(step.device && { device: step.device }) },
    cost: step.cost,
    discoveredAgentFiles: step.discoveredAgentFiles,
    host: {
      acceptsImageToolErrorCard: run.acceptsImageToolErrorCard,
      hooks: durableHooks(operation),
    },
    maxSteps: operation.maxSteps ?? undefined,
    messages: [],
    modelRuntimeConfig: { model: step.model, provider: step.provider },
    operationId: operation.id,
    operationToolSet: {
      enabledToolIds: run.tools.enabledIds,
      grantedToolIds: run.tools.grantedIds,
      manifestMap: {},
      sourceMap: run.tools.sources ?? {},
      tools: [],
    },
    origin: {
      agentId: operation.agentId ?? undefined,
      defaultTaskAssigneeAgentId: appContext?.defaultTaskAssigneeAgentId,
      documentId: appContext?.documentId ?? undefined,
      editingAgentId: appContext?.editingAgentId,
      editingGroupId: appContext?.editingGroupId,
      groupId: operation.chatGroupId ?? appContext?.groupId ?? undefined,
      lineage: { ...run.lineage, parentOperationId: operation.parentOperationId ?? undefined },
      projectId: run.projectId,
      scope: appContext?.scope ?? undefined,
      sessionId: appContext?.sessionId,
      sourceMessageId: appContext?.sourceMessageId,
      taskId: operation.taskId ?? undefined,
      threadId: operation.threadId ?? undefined,
      topicId: operation.topicId ?? undefined,
      trigger: operation.trigger ?? undefined,
      userId: operation.userId,
      workspaceId: operation.workspaceId ?? undefined,
    },
    plan: run.plan,
    principal: step.device
      ? {
          ...run.principal,
          actor: { ...run.principal?.actor, deviceScope: step.deviceScope },
        }
      : run.principal,
    status: 'running',
    stepCount: 0,
    usage: step.usage,
    world: {
      agent: run.agent,
      disabledPluginIds: run.disabledPluginIds,
      eval: run.evalContext,
      group: run.groupMembers && { agentMap: run.groupMembers },
      projectInstructions: run.instructionPaths?.map((path) => ({ content: '', path })),
    },
  } as unknown as AgentState;
}

/**
 * Definitions a tool may look at. Only its own is complete. Of the others,
 * tools only ask whether the run knows them. The activator also finds them by
 * the names of their APIs, which the engine sends with its calls.
 */
function manifestMap(call: ToolCall): Record<string, LobeToolManifest> {
  const { request, run, step } = call;
  const known = [...run.tools.knownIds, ...(step.activatedToolIds ?? [])];
  const map: Record<string, LobeToolManifest> = step.knownTools
    ? { ...step.knownTools }
    : Object.fromEntries(
        known.map((id) => [id, builtinManifest(id) ?? { api: [], identifier: id, meta: {} }]),
      );

  const own: LobeToolManifest | undefined = request.manifestJson
    ? JSON.parse(request.manifestJson)
    : builtinManifest(request.identifier);
  const connection = run.mcpParams?.[request.identifier];
  if (own)
    map[own.identifier] = connection ? Object.assign({}, own, { mcpParams: connection }) : own;
  if (call.answered && 'manifest' in call.answered) {
    const { manifest } = call.answered;
    map[request.identifier] = { ...own, ...manifest, api: own?.api ?? manifest.api };
  }
  return map;
}

function parseArguments(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    return isRecord(parsed) ? parsed : {};
  } catch {
    // The tool still gets the raw text. This copy is only for hooks.
    return {};
  }
}

/**
 * Another try is still the same call, which its hooks have already seen. A call
 * that went on later only passes the hooks that may withhold its result.
 */
function hooksFor(cleared: boolean, answered: boolean): HookDispatcher {
  if (!cleared && !answered) return hookDispatcher;
  return Object.assign(Object.create(hookDispatcher) as HookDispatcher, {
    dispatchBeforeToolCall: async () => null,
    evaluateToolCall: async () => undefined,
    ...(answered && {
      dispatch: (async (...args) => {
        if (args[1] !== 'afterToolCall') await hookDispatcher.dispatch(...args);
      }) as HookDispatcher['dispatch'],
    }),
  });
}

function registerEvalHooks({ db, operation, run }: ToolCall) {
  const plan = run.plan?.eval;
  if (operation.trigger !== RequestTrigger.Eval || !plan) return;
  // The gate goes first, so a refused call never reaches the forwarder.
  if (plan.allowedTools)
    hookDispatcher.registerRuntimeToolHooks(operation.id, [
      createEvalToolGateHook(plan.allowedTools),
    ]);
  if (plan.connectorSnapshots || plan.toolForwarding)
    hookDispatcher.registerRuntimeToolHooks(operation.id, [
      createEvalConnectorHook(
        { db, userId: operation.userId, workspaceId: operation.workspaceId ?? undefined },
        plan.connectorSnapshots ?? {},
        {
          attemptId: plan.attemptId,
          caseId: plan.caseId,
          legacyIdentifiers: Object.keys(plan.toolForwarding ?? {}),
        },
      ),
    ]);
}

/** Go waits for the end of this run, so it has to be the one that was started. */
const startedAs = ({ operationId }: { operationId?: string }) => {
  if (!operationId) throw new Error('A child was started without an operation');
  return operationId;
};

/**
 * Runs one call exactly as the previous engine does, through its own tool
 * transport. Differs in two ways: rows of the turn are returned instead of
 * written, and a failure that asks for another try is returned to Go.
 */
export async function runTool(call: ToolCall): Promise<ToolRunReply> {
  const { children, db, operation, request, run, signal, step } = call;
  const state = toolState(call);
  const { userId } = operation;
  const workspaceId = operation.workspaceId ?? undefined;
  const topicId = operation.topicId ?? undefined;
  const agentShareVisitor = run.principal?.actor?.shareVisitor;
  const attempt = step.attempt ?? 1;
  const { changes: row, messages } = captureToolRow(
    new MessageModel(db, userId, workspaceId, undefined, {
      includeShareVisitor: !!agentShareVisitor,
    }),
    request.dispatchId,
    request.toolMessageId,
  );
  registerEvalHooks(call);

  const tools = new ToolExecutionService({
    builtinToolsExecutor: new BuiltinToolsExecutor(db, userId),
    mcpService,
  });
  let finished: ToolRunResult | undefined;
  const executeTool: ToolExecutionService['executeTool'] = async (payload, toolContext) => {
    const { answered } = call;
    if (answered && 'result' in answered)
      return { ...answered.result, executionTime: answered.result.executionTime ?? 0 };
    const result = await tools.executeTool(payload, {
      ...toolContext,
      ...(answered && {
        executionTimeoutMs: Math.max(1, answered.deadline - Date.now()),
        mcpContinuation: answered.continuation,
      }),
      mcpInteraction: call.interaction,
    });
    if (isRetry(result) && attempt <= TOOL_MAX_RETRIES && !signal.aborted)
      throw new RetryableFailure(result);
    finished = result;
    return result;
  };

  const parent = { dispatchId: request.dispatchId, operation, run };
  const context: RuntimeExecutorContext = {
    abortSignal: signal,
    agentShareVisitor,
    billingAgentId: resolveRunRootAgentId(state.origin),
    botContext: run.principal?.actor?.bot,
    cancelVirtualSubAgent: (params) => children.cancelSubAgent(params, parent),
    execGroupMember: async (params) => {
      const index = row.anchors.findIndex((anchor) => anchor.id === params.anchorMessageId);
      const key = childKey(request.dispatchId, Math.max(index, 0));
      const member = await children.startMember({ ...params, key }, parent);
      if (member.started) (row.anchors[index] ?? row).childTurnId = startedAs(member);
      return member;
    },
    execVirtualSubAgent: async (params) => {
      const key = childKey(request.dispatchId);
      const child = await children.startSubAgent({ ...params, key }, parent);
      if (child.success && !child.steered) row.childTurnId = startedAs(child);
      return child;
    },
    hookDispatcher: hooksFor(!!call.cleared, !!call.answered),
    isInterrupted: async () => signal.aborted,
    messageModel: messages,
    operationId: operation.id,
    serverDB: db,
    stepIndex: request.stepIndex,
    // Without `sendToolExecute` the transport runs every call in this process.
    streamManager: {} as RuntimeExecutorContext['streamManager'],
    toolExecutionService: { executeTool } as ToolExecutionService,
    topicId,
    userId,
    workspaceId,
  };
  const transport = new ServerToolTransport(context);
  transport.maxRetries = 0;

  const payload: ChatToolPayload = {
    apiName: request.apiName,
    arguments: request.argumentsJson,
    id: request.toolCallId,
    identifier: request.identifier,
    type: request.source as ChatToolPayload['type'],
  };
  const effectiveManifestMap = manifestMap(call);
  const runContext: ToolRunContext = {
    abortSignal: signal,
    activatedSkills: step.activatedSkills,
    agentId: operation.agentId ?? undefined,
    assistantMessageId: request.assistantMessageId,
    callIndex: step.callIndex ?? 1,
    currentTodos: step.currentTodos as StepContextTodoItem[] | undefined,
    effectiveManifestMap,
    groupId: state.origin?.groupId,
    messageId: state.origin?.sourceMessageId,
    mode: step.mode,
    operationId: operation.id,
    parentMessageId: request.assistantMessageId,
    parsedArgs: parseArguments(request.argumentsJson),
    // Go wrote the row before it sent the call.
    reuseExistingMessage: true,
    state,
    stepIndex: request.stepIndex,
    threadId: operation.threadId ?? undefined,
    todoCallStreak: step.todoCallStreak,
    toolMessageId: request.toolMessageId,
    toolName: `${request.identifier}/${request.apiName}`,
    toolResultMaxLength: run.agent?.chatConfig?.toolResultMaxLength,
    toolSource: run.tools.sources?.[request.identifier],
    topicId,
    workspaceId,
  };

  let execution: ToolRunExecution;
  try {
    execution =
      (await transport.beforeToolCall(payload, runContext)) ??
      (await transport.run(payload, runContext));
  } catch (error) {
    if (error instanceof RetryableFailure)
      return { attempts: 1, result: error.result, retry: true, row };
    await transport.handleError(payload, error, runContext);
    throw error;
  }

  if (execution.interrupted) {
    // A hook that may withhold the result can no longer be asked.
    const shown =
      finished &&
      !finished.deferred &&
      !hookDispatcher.hasAfterToolCallControl(operation.id, state.host?.hooks);
    const result = shown
      ? await archiveRuntimeToolResult(
          { ...finished!, executionTime: finished!.executionTime ?? 0 },
          {
            agentId: operation.agentId,
            apiName: request.apiName,
            canReadArchive: [...run.tools.enabledIds, ...(step.activatedToolIds ?? [])].includes(
              AgentDocumentsIdentifier,
            ),
            identifier: request.identifier,
            limit: runContext.toolResultMaxLength,
            serverDB: db,
            toolCallId: request.toolCallId,
            topicId,
            userId,
            workspaceId,
          },
        )
      : { content: ABORTED_TOOL_CONTENT, success: false };
    const chargedCost = execution.result?.cost ?? finished?.cost;
    return {
      aborted: true,
      attempts: execution.attempts,
      ...(chargedCost !== undefined && { cost: chargedCost }),
      result,
      row,
    };
  }
  const { attempts, resultBlocked } = execution;
  if (execution.result.deferred) return { attempts, result: execution.result, row };

  // Go renders the agent files a tool found, because only it sees the whole batch.
  const result = { ...execution.result };
  const notStarted = result.state?.type === 'blocked' && result.state.phase !== 'afterToolCall';
  const cost = notStarted ? 0 : (result.cost ?? transport.getCost(runContext.toolName));
  if (result.workRegistration) {
    const totals = UsageCounter.accumulateTool({
      cost: state.cost,
      executionTime: result.executionTime ?? 0,
      success: result.success,
      toolCost: cost,
      toolName: runContext.toolName,
      usage: state.usage,
    });
    await transport.registerWork(
      {
        intent: result.workRegistration,
        sourceMessageId: request.toolMessageId,
        sourceToolCallId: request.toolCallId,
        sourceToolIdentifier: request.identifier,
        sourceToolName: request.apiName,
        state: { cost: totals.cost ?? state.cost, usage: totals.usage },
      },
      state,
    );
  }
  // A tool that hands its row back wrote state there which its result omits.
  if (execution.toolMessageId && row.state && result.state?.type !== 'blocked')
    result.state = { ...row.state, ...result.state };
  // Only a failure returned above is tried again, never what a hook answered.
  if (isRetry(result) && attempt <= TOOL_MAX_RETRIES)
    result.error = { ...(result.error as object), kind: 'stop' };
  return { attempts, cost, result, resultBlocked, row };
}
