import type { ChatToolPayload, WorkRegistrationIntent } from '@lobechat/types';

import { UsageCounter } from '../core';
import type {
  AgentRuntimeHost,
  ToolRunContext,
  ToolRunExecution,
  ToolRunResult,
  ToolWorkRegistration,
} from '../transport';
import type {
  AgentEvent,
  AgentInstruction,
  AgentRuntimeContext,
  AgentState,
  InstructionExecutor,
} from '../types';
import {
  countTrailingTodoCalls,
  extractActivatedSkillsFromMessages,
  extractTodosFromMessages,
  isTodoMutationCall,
  normalizeTodosState,
  redactResultForEvents,
} from '../utils';
import {
  getCredentialInjectionBlock,
  isCredentialGuardedTool,
  isCredentialInjectionCall,
  updateFailedCredentialInjections,
} from '../utils/credentialInjectionGuard';
import {
  applyAgentFileDiscovery,
  createAgentFileBatchSeen,
  hasSkillsTool,
} from '../utils/discoveredAgentFiles';
import { hasNonPersistedMessage } from '../utils/messagePersistence';
import { selectEffectiveToolManifestMap, selectToolSourceMap } from '../utils/operationToolSet';
import { updateToolErrorStreaks, withRepeatedToolErrorNote } from '../utils/toolErrorStreak';
import { settleAbortedToolRows } from './abortedToolRows';
import { persistActivatedTools } from './persistActivatedTools';
import { rereadMessages } from './rereadMessages';
import { resetUnresolvedToolFeedback } from './resolveTools';
import {
  createToolMessage,
  isBlockedBeforeExecution,
  isPersistFatal,
  persistToolResultMetadata,
  publishError,
  updateExistingToolMessage,
} from './toolPersistence';
import { resolveToolReplay } from './toolReplay';

const TOOL_EXECUTION_PHASE = 'tool_execution';
const DEFAULT_TOOL_MAX_RETRIES = 2;

interface ToolResultEntry {
  data: ToolRunResult;
  executionTime: number;
  isSuccess: boolean;
  /** Tool message this result was persisted to — provenance for Work versions. */
  sourceMessageId?: string;
  toolCall: ChatToolPayload;
  toolCallId: string;
  usageParams?: {
    executionTime: number;
    success: boolean;
    toolCost: number;
    toolName: string;
  };
  /** Carried so the post-batch accumulate loop can persist the Work version. */
  workRegistration?: WorkRegistrationIntent;
}

const nowIso = () => new Date().toISOString();

const requireToolTransport = (host: AgentRuntimeHost) => {
  const tools = host.transports.tools;
  if (!tools) {
    throw new Error('ToolTransport is required for tool executors');
  }
  return tools;
};

/** Refused by a policy or the user, so it says nothing about the call itself. */
const isRefusedCall = (execution: ToolRunExecution) =>
  execution.resultBlocked === true || isBlockedBeforeExecution(execution.result);

const toolNameOf = (tool: ChatToolPayload) => `${tool.identifier}/${tool.apiName}`;

const resolveToolSource = (state: AgentState, tool: ChatToolPayload): string | undefined =>
  selectToolSourceMap(state)[tool.identifier];

const parseToolArgs = (tool: ChatToolPayload): Record<string, unknown> => {
  try {
    if (typeof tool.arguments === 'string') {
      const parsed = JSON.parse(tool.arguments) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    }

    return tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : {};
  } catch {
    // Execution still receives the raw arguments; this preview is only for hooks.
    return {};
  }
};

const buildEffectiveManifestMap = (state: AgentState): Record<string, any> =>
  selectEffectiveToolManifestMap(state);
/**
 * Resource an API call mutates, read from the argument its manifest names in
 * `serializeBy`. Undefined when the API declares none or the argument is not a
 * non-empty string.
 */
const readSerializeKey = (tool: ChatToolPayload, argName: string): string | undefined => {
  try {
    const value = JSON.parse(tool.arguments || '{}')?.[argName];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Split a batch into lanes. Calls within a lane run one after another in
 * emission order; lanes run concurrently. The flags live on the manifest API
 * entry, so they are read from the same effective map the run context exposes
 * to executors.
 *
 * - every call to an API marked `ordered` shares one lane, and so does every
 *   todo mutation (each must read the list the previous one produced);
 * - calls to one tool that name the same resource through `serializeBy` (the
 *   same file path) share a lane, across that tool's APIs;
 * - everything else gets a lane of its own.
 */
const planBatchLanes = (
  state: AgentState,
  toolsCalling: ChatToolPayload[],
): ChatToolPayload[][] => {
  const manifestMap = buildEffectiveManifestMap(state);
  const ordered: ChatToolPayload[] = [];
  const serialized = new Map<string, ChatToolPayload[]>();
  const lanes: ChatToolPayload[][] = [ordered];

  for (const tool of toolsCalling) {
    const apis = manifestMap[tool.identifier]?.api as
      Array<{ name?: string; ordered?: boolean; serializeBy?: string }> | undefined;
    const api = apis?.find((item) => item.name === tool.apiName);

    if (api?.ordered === true || isTodoMutationCall(tool.identifier, tool.apiName)) {
      ordered.push(tool);
      continue;
    }

    const resource = api?.serializeBy ? readSerializeKey(tool, api.serializeBy) : undefined;
    if (resource === undefined) {
      lanes.push([tool]);
      continue;
    }

    const key = `${tool.identifier}\u0000${resource}`;
    const lane = serialized.get(key);
    if (lane) lane.push(tool);
    else {
      const created = [tool];
      serialized.set(key, created);
      lanes.push(created);
    }
  }

  return lanes.filter((lane) => lane.length > 0);
};

const resolveCallIndex = (state: AgentState, toolName: string) => {
  const existingToolStats = state.usage?.tools?.byTool?.find((tool) => tool.name === toolName);
  return (existingToolStats?.calls ?? 0) + 1;
};

const createRunContext = ({
  host,
  mode,
  parentMessageId,
  assistantMessageId = parentMessageId,
  state,
  stepContext,
  tool,
  toolMessageId,
}: {
  host: AgentRuntimeHost;
  mode: ToolRunContext['mode'];
  parentMessageId: string;
  assistantMessageId?: string;
  state: AgentState;
  stepContext?: AgentRuntimeContext['stepContext'];
  tool: ChatToolPayload;
  toolMessageId?: string;
}): ToolRunContext => {
  const toolName = toolNameOf(tool);
  const toolSource = resolveToolSource(state, tool);
  const agentConfig = state.world?.agent as
    { chatConfig?: { toolResultMaxLength?: number } } | undefined;

  return {
    abortSignal: host.operation.abortSignal,
    activatedSkills: extractActivatedSkillsFromMessages(state.messages),
    agentId: host.operation.agentId ?? state.origin?.agentId,
    assistantMessageId,
    callIndex: resolveCallIndex(state, toolName),
    // Todo state is reconstructed from message history for the same reason the
    // prompt side does it (`serverCallLlmContextBuilder`): the plan document is
    // a best-effort mirror that only exists once `createPlan` has run, so the
    // tool-execution side must not treat it as the source of truth.
    currentTodos: extractTodosFromMessages(state.messages)?.items,
    todoCallStreak: countTrailingTodoCalls(state.messages, new Set([tool.id])),
    effectiveManifestMap: buildEffectiveManifestMap(state),
    groupId: host.operation.groupId ?? state.origin?.groupId,
    messageId: state.origin?.sourceMessageId,
    mode,
    operationId: host.operation.operationId,
    parentMessageId,
    parsedArgs: parseToolArgs(tool),
    reuseExistingMessage: !!toolMessageId,
    state,
    stepIndex: host.operation.stepIndex,
    stepContext,
    threadId: host.operation.threadId ?? state.origin?.threadId,
    toolMessageId,
    toolName,
    toolResultMaxLength: agentConfig?.chatConfig?.toolResultMaxLength,
    toolSource,
    topicId: host.operation.topicId ?? state.origin?.topicId,
    workspaceId: state.origin?.workspaceId ?? host.operation.workspaceId,
  };
};

class ToolAbortedError extends Error {
  constructor() {
    super('Tool execution aborted');
    this.name = 'AbortError';
  }
}

/**
 * Did this rejection come from the operation being aborted?
 *
 * Name-matching alone is wrong: a transport's own fetch timeout or an internal
 * cancellation also rejects with `AbortError`, and treating that as "the user
 * pressed Stop" would swallow `handleError`, drop the error telemetry, and
 * persist a row claiming the user aborted a tool that actually failed.
 *
 * Our sentinel is definitive. A foreign `AbortError` only counts when the
 * operation signal is genuinely aborted — that is a transport honouring the
 * signal we handed it, which is the same event by another route.
 */
const isOperationAbort = (error: unknown, signal?: AbortSignal): boolean => {
  if (error instanceof ToolAbortedError) return true;

  return !!signal?.aborted && error instanceof Error && error.name === 'AbortError';
};

/**
 * Run a tool, but stop waiting the moment the operation is aborted.
 *
 * The transport may keep running in the background — work already handed to a
 * device or a remote process cannot be recalled. What this buys is the step
 * boundary arriving at once instead of after a multi-minute tool, and the
 * caller settling the call's row rather than leaving it open forever.
 */
const raceToolAbort = async <T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return run();
  // Checked BEFORE `run()` — taking a thunk rather than a promise is the whole
  // point. With an already-aborted signal (the poll fired as this executor was
  // entered) an eagerly-evaluated argument would have launched the tool, and no
  // transport inspects `context.abortSignal` before starting its own work, so
  // Stop would still spawn the process and only record an aborted row after.
  if (signal.aborted) throw new ToolAbortedError();

  const started = run();

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new ToolAbortedError());
    signal.addEventListener('abort', onAbort, { once: true });
    // Observe the transport before the synchronous-abort recheck below. The
    // outer race may already be settled, but a started transport can still
    // reject later and must not surface as an unhandled rejection.
    started.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    // The signal can fire between `run()` starting and the listener attaching —
    // a transport that aborts from inside its own synchronous setup does exactly
    // that. Without this re-check the listener is registered too late, nothing
    // rejects, and a run that never settles hangs the step forever.
    if (signal.aborted) {
      reject(new ToolAbortedError());
      return;
    }
  });
};

/**
 * Close out one call that an abort caught mid-flight.
 *
 * Settled inline, in the same invocation that noticed the abort, rather than
 * handed to a later step: everything needed is already here, and a follow-up
 * step is exactly what cannot be relied on once a run is being torn down.
 * `status` deliberately stays as-is — whether the run ends is the caller's
 * decision (a user Stop persists `interrupted` independently), not this
 * executor's.
 */
const settleAbortedCall = async ({
  events,
  existingToolMessageId,
  host,
  parentMessageId,
  state,
  tool,
}: {
  events: AgentEvent[];
  existingToolMessageId?: string;
  host: AgentRuntimeHost;
  parentMessageId: string;
  state: AgentState;
  tool: ChatToolPayload;
}) => {
  const settled = await settleAbortedToolRows({
    existingToolMessageIds: existingToolMessageId
      ? { [tool.id]: existingToolMessageId }
      : undefined,
    host,
    parentMessageId,
    state,
    toolsCalling: [tool],
  });

  const newState = structuredClone(state);
  newState.messages.push(...settled.messages);
  newState.lastModified = nowIso();

  return {
    events,
    newState,
    nextContext: {
      payload: { parentMessageId: settled.messageIds[tool.id] ?? parentMessageId },
      phase: 'tool_result' as const,
      session: {
        messageCount: newState.messages.length,
        sessionId: host.operation.operationId,
        status: newState.status,
        stepCount: state.stepCount + 1,
      },
    },
  };
};

/**
 * A deferred tool's runtime has already created the row its result will be
 * backfilled into (e.g. `callSubAgent`'s pending placeholder) and hands the id
 * back on the execution state. Lift it out so the pause chunk can advertise it.
 */
const deferredToolMessageId = (result: { state?: unknown }): string | undefined => {
  const state = result.state as { toolMessageId?: unknown } | undefined;
  return typeof state?.toolMessageId === 'string' ? state.toolMessageId : undefined;
};

const pauseForTools = async ({
  host,
  instruction,
  reason,
  state,
  toolMessageIds,
  toolsCalling,
}: {
  host: AgentRuntimeHost;
  instruction?: AgentInstruction;
  reason: string;
  state: AgentState;
  /** Exact rows for this parked invocation, also persisted for scoped completion. */
  toolMessageIds?: Record<string, string>;
  toolsCalling: ChatToolPayload[];
}) => {
  await host.transports.stream.publishChunk({
    chunkType: 'tools_calling',
    stepIndex: host.operation.stepIndex,
    ...(toolMessageIds && Object.keys(toolMessageIds).length > 0 && { toolMessageIds }),
    toolsCalling,
  });

  const interruptedAt = nowIso();
  const newState = structuredClone(state);
  newState.lastModified = interruptedAt;
  newState.status = 'waiting_for_async_tool';
  newState.interruption = {
    canResume: true,
    interruptedAt,
    ...(instruction && { interruptedInstruction: instruction }),
    reason,
  };
  newState.pendingToolsCalling = toolsCalling;
  newState.pendingToolMessageIds = toolMessageIds;

  // Same rule as the human-approval pause: an approve resume seeds an assistant
  // placeholder for its first `call_llm`, but an approved async tool (a group
  // member task, a sub-agent) parks the run instead. The server-side resume
  // writes its own reply once the tool lands, so the seed would stay behind as
  // an empty "…" sibling that hides that reply. A client-tool pause keeps it:
  // its result resumes this same turn and fills the seed.
  if (reason === 'async_tool' && newState.pendingAssistantMessageId) {
    const orphanId = newState.pendingAssistantMessageId;
    newState.pendingAssistantMessageId = undefined;
    try {
      await host.transports.messages.deleteMessage(orphanId);
    } catch {
      // leaving the placeholder is cosmetic; parking correctly is not
    }
  }

  return {
    events: [
      {
        canResume: true,
        interruptedAt,
        reason,
        type: 'interrupted' as const,
      },
    ],
    newState,
  };
};

export const callTool =
  (host: AgentRuntimeHost): InstructionExecutor =>
  async (instruction, entryState, runtimeContext) => {
    const state = resetUnresolvedToolFeedback(entryState);
    const { payload } = instruction as Extract<AgentInstruction, { type: 'call_tool' }>;
    const tools = requireToolTransport(host);
    const tool = payload.toolCalling;
    const events: AgentEvent[] = [];
    const replay = await resolveToolReplay({
      existingToolMessageId: payload.skipCreateToolMessage ? payload.parentMessageId : undefined,
      host,
      parentMessageId: payload.parentMessageId,
      tool,
    });
    const runContext = createRunContext({
      host,
      mode: 'single',
      parentMessageId: payload.parentMessageId,
      assistantMessageId: replay.assistantMessageId,
      state,
      stepContext: runtimeContext?.stepContext,
      tool,
      toolMessageId: replay.toolMessageId,
    });

    await host.transports.stream.publishEvent({
      data: payload,
      stepIndex: host.operation.stepIndex,
      type: 'tool_start',
    });

    try {
      const credentialBlock = !replay.execution
        ? getCredentialInjectionBlock(state.failedCredentialInjections, tool)
        : undefined;
      const intercepted =
        replay.execution ??
        credentialBlock ??
        (await raceToolAbort(
          () => tools.beforeToolCall?.(tool, runContext) ?? Promise.resolve(undefined),
          host.operation.abortSignal,
        ));
      if (!replay.execution && host.operation.abortSignal?.aborted) throw new ToolAbortedError();
      if (!intercepted && runContext.toolSource === 'client' && !tools.canRunClientTools) {
        const paused = await pauseForTools({
          host,
          instruction,
          reason: 'client_tool_execution',
          state,
          toolsCalling: [tool],
        });

        // Stop can arrive while the chunk is being published. Do not return a
        // parked state after that asynchronous gap: no client result will ever
        // resume an operation that has already been interrupted.
        if (host.operation.abortSignal?.aborted) {
          return settleAbortedCall({
            events,
            existingToolMessageId: replay.toolMessageId,
            host,
            parentMessageId: payload.parentMessageId,
            state,
            tool,
          });
        }

        return paused;
      }

      const execution =
        intercepted ??
        (await raceToolAbort(() => tools.run(tool, runContext), host.operation.abortSignal));

      if (execution.interrupted) {
        // The transport bailed after creating its optimistic row but before a
        // result existed. Close the call out here — returning `state` untouched
        // used to strand the tool_call_id with no row at all.
        return settleAbortedCall({
          events,
          existingToolMessageId: replay.toolMessageId,
          host,
          parentMessageId: payload.parentMessageId,
          state,
          tool,
        });
      }

      if (execution.result.deferred) {
        const deferredId = deferredToolMessageId(execution.result);
        return pauseForTools({
          host,
          reason: 'async_tool',
          state,
          toolMessageIds: deferredId ? { [tool.id]: deferredId } : undefined,
          toolsCalling: [tool],
        });
      }

      const countsAsError = !isRefusedCall(execution);
      const executionResult = applyAgentFileDiscovery(
        countsAsError && !replay.execution
          ? withRepeatedToolErrorNote(state, tool, execution.result)
          : execution.result,
        {
          blocked: execution.resultBlocked,
          seen: createAgentFileBatchSeen(),
          skillsToolAvailable: hasSkillsTool(runContext.effectiveManifestMap),
        },
      );
      const executionTime = executionResult.executionTime ?? 0;
      const isSuccess = executionResult.success;

      await host.transports.stream.publishEvent({
        data: {
          executionTime,
          isSuccess,
          attempts: execution.attempts,
          maxAttempts: isBlockedBeforeExecution(executionResult)
            ? 0
            : (tools.maxRetries ?? DEFAULT_TOOL_MAX_RETRIES) + 1,
          payload,
          phase: TOOL_EXECUTION_PHASE,
          result: redactResultForEvents(executionResult),
        },
        stepIndex: host.operation.stepIndex,
        type: 'tool_end',
      });

      let toolMessageId: string;
      if (execution.toolMessageId) {
        toolMessageId = execution.toolMessageId;
        if (!execution.resultPersisted) {
          await updateExistingToolMessage({
            host,
            ownedByTransport: true,
            result: executionResult,
            toolMessageId,
            resultBlocked: execution.resultBlocked,
          });
        }
      } else if (replay.toolMessageId) {
        toolMessageId = replay.toolMessageId;
        await updateExistingToolMessage({
          host,
          result: executionResult,
          toolMessageId,
          resultBlocked: execution.resultBlocked,
        });
      } else {
        const toolMessage = await createToolMessage({
          host,
          parentMessageId: payload.parentMessageId,
          result: executionResult,
          resultBlocked: execution.resultBlocked,
          state,
          tool,
        });
        toolMessageId = toolMessage.id;
      }

      if (execution.resultPersisted && !replay.execution) {
        await persistToolResultMetadata(host, toolMessageId, executionResult, execution.result);
      }
      const newState = structuredClone(state);
      if (countsAsError) {
        newState.toolCallRepeatGuard = updateToolErrorStreaks(newState.toolCallRepeatGuard, [
          { outcome: execution.result, tool },
        ]);
      }
      newState.failedCredentialInjections = updateFailedCredentialInjections(
        newState.failedCredentialInjections,
        [{ outcome: execution.result, tool }],
      );
      if (execution.resultPersisted) {
        newState.messages = await rereadMessages(host, state, {
          agentId: runContext.agentId,
          groupId: runContext.groupId,
          threadId: runContext.threadId,
          topicId: runContext.topicId,
        });
      } else {
        /**
         * Preserve the durable row id in the in-memory turn. The next gateway
         * step uses message ids to rebuild media refs before its DB rehydrate,
         * and an id-less tool result makes that safety gate keep the stale
         * snapshot instead.
         */
        const toolMessage = {
          content: executionResult.content,
          id: toolMessageId,
          plugin: tool,
          pluginState: executionResult.state,
          role: 'tool',
          tool_call_id: tool.id,
        };
        const existingIndex = newState.messages.findIndex(
          (message) => message.id === toolMessageId,
        );
        if (existingIndex >= 0) newState.messages[existingIndex] = toolMessage;
        else newState.messages.push(toolMessage);
      }
      newState.lastModified = nowIso();

      events.push({
        id: tool.id,
        result: redactResultForEvents(executionResult),
        type: 'tool_result',
      });

      const toolCost = isBlockedBeforeExecution(executionResult)
        ? 0
        : (tools.getCost?.(runContext.toolName) ?? 0);
      const { usage, cost } = UsageCounter.accumulateTool({
        cost: newState.cost,
        executionTime,
        success: isSuccess,
        toolCost,
        toolName: runContext.toolName,
        usage: newState.usage,
      });

      newState.usage = usage;
      if (cost) newState.cost = cost;

      // Persist the Work version ONCE, now that `accumulateTool` has resolved
      // the cumulative cost. The tool execution only produced the registration
      // intent (task / skill / document identity); provenance + cost are
      // stamped here at insert time — no cost-less insert + later backfill.
      if (executionResult.workRegistration) {
        await tools.registerWork?.(
          {
            intent: executionResult.workRegistration,
            sourceMessageId: toolMessageId,
            sourceToolCallId: tool.id,
            sourceToolIdentifier: tool.identifier,
            sourceToolName: tool.apiName,
            state: { cost: newState.cost, usage: newState.usage },
          },
          newState,
        );
      }

      persistActivatedTools({
        effectiveManifestMap: runContext.effectiveManifestMap,
        newState,
        results: [
          {
            data: executionResult,
            isSuccess,
            toolCall: tool,
            toolCallId: tool.id,
          },
        ],
        stepCount: state.stepCount,
      });

      const legacyAgentInvocationStateType = executionResult.state?.type as string | undefined;
      const isLegacyAgentInvocationState =
        legacyAgentInvocationStateType === 'execSubAgent' ||
        legacyAgentInvocationStateType === 'execSubAgents';

      if (executionResult.stop && !isLegacyAgentInvocationState) {
        newState.status = 'done';
        return { events, newState };
      }

      return {
        events,
        newState,
        nextContext: {
          payload: {
            data: executionResult,
            // Server-observed span vs the device's own — their difference is
            // the dispatch overhead, which only the trace can show after the fact.
            deviceExecutionTime: execution.result.deviceExecutionTime,
            executionTime,
            isSuccess,
            parentMessageId: toolMessageId,
            ...(isLegacyAgentInvocationState && { stop: true }),
            toolCall: tool,
            toolCallId: tool.id,
          },
          phase: 'tool_result',
          session: {
            eventCount: events.length,
            messageCount: newState.messages.length,
            sessionId: host.operation.operationId,
            status: 'running',
            stepCount: state.stepCount + 1,
          },
          stepUsage: {
            cost: toolCost,
            toolName: runContext.toolName,
            unitPrice: toolCost,
            usageCount: 1,
          },
        },
      };
    } catch (error) {
      if (isPersistFatal(error)) throw error;

      // An abort is not a tool failure: no error row, no retry bookkeeping,
      // no `handleError`. Just close the call out with an aborted row.
      if (isOperationAbort(error, host.operation.abortSignal)) {
        return settleAbortedCall({
          events,
          existingToolMessageId: replay.toolMessageId,
          host,
          parentMessageId: payload.parentMessageId,
          state,
          tool,
        });
      }

      await tools.handleError?.(tool, error, runContext);
      await publishError(host, error, TOOL_EXECUTION_PHASE);

      events.push({ error, type: 'error' });

      return {
        events,
        newState: state,
      };
    }
  };

export const callToolsBatch =
  (host: AgentRuntimeHost): InstructionExecutor =>
  async (instruction, entryState, runtimeContext) => {
    const state = resetUnresolvedToolFeedback(entryState);
    const { payload } = instruction as Extract<AgentInstruction, { type: 'call_tools_batch' }>;
    const parentMessageId = payload.parentMessageId as string;
    const toolsCalling = payload.toolsCalling as ChatToolPayload[];
    // Batch human approval resumes onto rows the approval pause already created.
    const existingToolMessageIds: Record<string, string> = Object.assign(
      Object.create(null),
      payload.existingToolMessageIds,
    );
    const tools = requireToolTransport(host);
    const events: AgentEvent[] = [];
    const clientTools: ChatToolPayload[] = [];
    const serverTools: ChatToolPayload[] = [];

    const replays = new Map(
      await Promise.all(
        toolsCalling.map(async (tool) => {
          const replay = await resolveToolReplay({
            existingToolMessageId: existingToolMessageIds[tool.id],
            host,
            parentMessageId,
            tool,
          });
          if (replay.toolMessageId) existingToolMessageIds[tool.id] = replay.toolMessageId;
          return [tool.id, replay] as const;
        }),
      ),
    );

    const hasCredentialInjectInBatch = toolsCalling.some(isCredentialInjectionCall);
    for (const tool of toolsCalling) {
      if (
        !replays.get(tool.id)?.execution &&
        !tools.beforeToolCall &&
        !getCredentialInjectionBlock(state.failedCredentialInjections, tool) &&
        !(hasCredentialInjectInBatch && isCredentialGuardedTool(tool)) &&
        resolveToolSource(state, tool) === 'client' &&
        !tools.canRunClientTools
      )
        clientTools.push(tool);
      else serverTools.push(tool);
    }

    if (clientTools.length > 0 && serverTools.length === 0) {
      // Same reasoning as the single-call path: an aborted run never comes back
      // to collect these, so parking them strands every tool_call_id in the batch.
      if (host.operation.abortSignal?.aborted) {
        const { messages } = await settleAbortedToolRows({
          existingToolMessageIds,
          host,
          parentMessageId,
          state,
          toolsCalling: clientTools,
        });
        const abortedState = structuredClone(state);
        abortedState.messages.push(...messages);
        abortedState.lastModified = nowIso();

        return { events, newState: abortedState };
      }

      const paused = await pauseForTools({
        host,
        reason: 'client_tool_execution',
        state,
        toolsCalling: clientTools,
      });

      if (host.operation.abortSignal?.aborted) {
        const { messages } = await settleAbortedToolRows({
          existingToolMessageIds,
          host,
          parentMessageId,
          state,
          toolsCalling: clientTools,
        });
        const abortedState = structuredClone(state);
        abortedState.messages.push(...messages);
        abortedState.lastModified = nowIso();

        return { events, newState: abortedState };
      }

      return paused;
    }

    const toolResults: ToolResultEntry[] = [];
    /** Results as the tools returned them, for the repeated-error streaks. */
    const outcomes: Parameters<typeof updateToolErrorStreaks>[1] = [];
    const agentFileSeen = createAgentFileBatchSeen();
    /**
     * Calls this batch could not settle because the operation was aborted
     * mid-flight. Tracked separately from `deferredTools` (which are alive and
     * will call back) — these need `aborted` rows before the next `call_llm`.
     */
    const abortedTools: ChatToolPayload[] = [];
    const deferredTools: ChatToolPayload[] = [];
    // `tool_call_id → placeholder message id` for the deferred tools in this batch.
    const deferredToolMessageIds: Record<string, string> = {};
    const toolsToExecute = serverTools.length > 0 ? serverTools : toolsCalling;
    // `state.messages` is the snapshot from before the batch, so a todo call
    // rebuilt from it alone would miss its siblings' writes: `clearTodos` then
    // `createTodos` resurrected the cleared items, and `createTodos` then
    // `updateTodos(index: 0)` edited a stale item. Todo calls share the ordered
    // lane, so each reads the list (and streak) the previous one left behind —
    // through both `currentTodos` (server) and `stepContext.todos`, which the
    // client transport hands to the lobe-agent client executor.
    let batchFailedCreds = state.failedCredentialInjections;
    let batchTodos: ReturnType<typeof normalizeTodosState>;
    // Streak per todo call in emission order: todo siblings before it extend
    // the history streak, any other call before it resets it.
    const todoStreaks = new Map<string, number>();
    let todoStreak = countTrailingTodoCalls(
      state.messages,
      new Set(toolsCalling.map((tool) => tool.id)),
    );
    for (const tool of toolsCalling) {
      if (!isTodoMutationCall(tool.identifier, tool.apiName)) {
        todoStreak = 0;
        continue;
      }
      todoStreaks.set(tool.id, todoStreak++);
    }

    const runOne = async (tool: ChatToolPayload) => {
      const existingMessageId = Object.hasOwn(existingToolMessageIds, tool.id)
        ? existingToolMessageIds[tool.id]
        : undefined;
      const runContext = createRunContext({
        host,
        mode: 'batch',
        parentMessageId,
        state,
        stepContext: runtimeContext?.stepContext,
        tool,
        toolMessageId: existingMessageId,
      });
      const isTodoCall = isTodoMutationCall(tool.identifier, tool.apiName);
      if (isTodoCall) {
        if (batchTodos) {
          runContext.currentTodos = batchTodos.items;
          runContext.stepContext = { ...runContext.stepContext, todos: batchTodos };
        }
        runContext.todoCallStreak = todoStreaks.get(tool.id);
      }

      await host.transports.stream.publishEvent({
        data: { parentMessageId, toolCalling: tool },
        stepIndex: host.operation.stepIndex,
        type: 'tool_start',
      });

      try {
        const credentialBlock = !replays.get(tool.id)?.execution
          ? getCredentialInjectionBlock(batchFailedCreds, tool)
          : undefined;
        const intercepted =
          replays.get(tool.id)?.execution ??
          credentialBlock ??
          (await raceToolAbort(
            () => tools.beforeToolCall?.(tool, runContext) ?? Promise.resolve(undefined),
            host.operation.abortSignal,
          ));
        if (!replays.get(tool.id)?.execution && host.operation.abortSignal?.aborted)
          throw new ToolAbortedError();
        if (!intercepted && runContext.toolSource === 'client' && !tools.canRunClientTools) {
          clientTools.push(tool);
          return;
        }
        const execution =
          intercepted ??
          (await raceToolAbort(() => tools.run(tool, runContext), host.operation.abortSignal));

        if (execution.interrupted) {
          abortedTools.push(tool);
          return;
        }

        if (execution.result.deferred) {
          deferredTools.push(tool);
          const deferredId = deferredToolMessageId(execution.result);
          if (deferredId) deferredToolMessageIds[tool.id] = deferredId;
          return;
        }

        const replayed = !!replays.get(tool.id)?.execution;
        const countsAsError = !isRefusedCall(execution);
        const executionResult = applyAgentFileDiscovery(
          countsAsError && !replayed
            ? withRepeatedToolErrorNote(state, tool, execution.result)
            : execution.result,
          {
            blocked: execution.resultBlocked,
            seen: agentFileSeen,
            skillsToolAvailable: hasSkillsTool(runContext.effectiveManifestMap),
          },
        );
        if (countsAsError) outcomes.push({ outcome: execution.result, tool });
        const executionTime = executionResult.executionTime ?? 0;
        const isSuccess = executionResult.success;
        if (isCredentialInjectionCall(tool)) {
          batchFailedCreds = updateFailedCredentialInjections(batchFailedCreds, [
            { outcome: execution.result, tool },
          ]);
        }
        if (isTodoCall) {
          const todos = normalizeTodosState(executionResult.state?.todos, nowIso());
          if (todos) batchTodos = todos;
        }

        await host.transports.stream.publishEvent({
          data: {
            executionTime,
            isSuccess,
            attempts: execution.attempts,
            maxAttempts: isBlockedBeforeExecution(executionResult)
              ? 0
              : (tools.maxRetries ?? DEFAULT_TOOL_MAX_RETRIES) + 1,
            payload: { parentMessageId, toolCalling: tool },
            phase: TOOL_EXECUTION_PHASE,
            result: redactResultForEvents(executionResult),
          },
          stepIndex: host.operation.stepIndex,
          type: 'tool_end',
        });

        let toolMessageId: string;
        if (execution.toolMessageId) {
          toolMessageId = execution.toolMessageId;
          if (!execution.resultPersisted) {
            await updateExistingToolMessage({
              host,
              ownedByTransport: true,
              result: executionResult,
              toolMessageId,
              resultBlocked: execution.resultBlocked,
            });
          }
        } else if (existingMessageId) {
          // Batch approval resume: fill the pending placeholder in place.
          // Creating a fresh row here would leave the approved-but-empty
          // original stranded under the same assistant.
          toolMessageId = existingMessageId;
          await updateExistingToolMessage({
            host,
            result: executionResult,
            toolMessageId,
            resultBlocked: execution.resultBlocked,
          });
        } else {
          const toolMessage = await createToolMessage({
            host,
            parentMessageId,
            result: executionResult,
            resultBlocked: execution.resultBlocked,
            state,
            tool,
          });
          toolMessageId = toolMessage.id;
        }

        if (execution.resultPersisted && !replays.get(tool.id)?.execution) {
          await persistToolResultMetadata(host, toolMessageId, executionResult, execution.result);
        }

        // `sourceMessageId` + `workRegistration` are carried so the
        // post-batch accumulate loop can persist the Work version ONCE with
        // this call's cumulative cost (known only then).
        const resultEntry: ToolResultEntry = {
          data: executionResult,
          executionTime,
          isSuccess,
          sourceMessageId: toolMessageId,
          toolCall: tool,
          toolCallId: tool.id,
          workRegistration: executionResult.workRegistration,
        };

        events.push({
          id: tool.id,
          result: redactResultForEvents(executionResult),
          type: 'tool_result',
        });

        const toolCost = isBlockedBeforeExecution(executionResult)
          ? 0
          : (tools.getCost?.(runContext.toolName) ?? 0);
        resultEntry.usageParams = {
          executionTime,
          success: isSuccess,
          toolCost,
          toolName: runContext.toolName,
        };
        toolResults.push(resultEntry);
      } catch (error) {
        if (isPersistFatal(error)) throw error;

        // Abort is not a tool failure — see `callTool`. Siblings that already
        // finished keep their real results; this one is collected for the
        // aborted-row settle after the batch.
        if (isOperationAbort(error, host.operation.abortSignal)) {
          abortedTools.push(tool);
          return;
        }

        await tools.handleError?.(tool, error, runContext);
        await publishError(host, error, TOOL_EXECUTION_PHASE);

        events.push({ error, type: 'error' });
      }
    };

    // Calls to an API marked `ordered` (posting successive chat messages) run
    // one after another in the order the model emitted them: handing them to
    // the platform concurrently let the channel keep whichever request landed
    // first, so a report emitted as nine sends arrived shuffled. Calls that
    // mutate the same resource (`serializeBy`, e.g. several edits to one file)
    // queue the same way: devices that apply them concurrently read one
    // snapshot and keep only the last write, while each call reports success.
    // Each chain runs alongside everything else, so a read-only sibling never
    // waits on it.
    // Credential injection calls finish first so commands in the same batch
    // either see the freshly injected credentials or are blocked immediately
    // when injection fails (preventing silent fallback to stale local tokens).
    const credentialInjectCalls = toolsToExecute.filter(isCredentialInjectionCall);
    const remainingCalls =
      credentialInjectCalls.length > 0
        ? toolsToExecute.filter((tool) => !isCredentialInjectionCall(tool))
        : toolsToExecute;

    for (const tool of credentialInjectCalls) await runOne(tool);

    if (remainingCalls.length > 0) {
      await Promise.all(
        planBatchLanes(state, remainingCalls).map(async (lane) => {
          for (const tool of lane) await runOne(tool);
        }),
      );
    }

    // Allowed client tools are waiting for the pause below to hand them to the
    // client; they have not launched any work. Once the operation
    // is aborted that pause parks calls into a run nothing will resume, so their
    // tool_call_ids would keep no rows at all. Settle them alongside the ones
    // caught mid-flight, and skip the pause entirely.
    const aborted = host.operation.abortSignal?.aborted ?? false;
    const unstartedOnAbort = aborted ? clientTools : [];
    const toSettle = [...abortedTools, ...unstartedOnAbort];

    // Close out everything the abort left unsettled BEFORE the message refresh
    // below, so the rows are part of the state this step returns.
    if (toSettle.length > 0) {
      await settleAbortedToolRows({
        existingToolMessageIds,
        host,
        parentMessageId,
        state,
        toolsCalling: toSettle,
      });
    }

    const newState = structuredClone(state);
    newState.toolCallRepeatGuard = updateToolErrorStreaks(newState.toolCallRepeatGuard, outcomes);
    newState.failedCredentialInjections = batchFailedCreds;
    // Work-registration intents produced by the tool executions, paired with
    // the cumulative cost as of their tool call so the version is inserted ONCE.
    const workRegistrations: ToolWorkRegistration[] = [];
    for (const result of toolResults) {
      if (!result.usageParams) continue;

      const { usage, cost } = UsageCounter.accumulateTool({
        ...result.usageParams,
        cost: newState.cost,
        usage: newState.usage,
      });
      newState.usage = usage;
      if (cost) newState.cost = cost;

      if (result.workRegistration) {
        // Snapshot the running totals as of this tool call so the version is
        // inserted with the right cumulative cost; the writes fire together
        // below (each targets its own sourceToolCallId row).
        workRegistrations.push({
          intent: result.workRegistration,
          sourceMessageId: result.sourceMessageId,
          sourceToolCallId: result.toolCallId,
          sourceToolIdentifier: result.toolCall.identifier,
          sourceToolName: result.toolCall.apiName,
          state: { cost: newState.cost, usage: newState.usage },
        });
      }
    }
    if (workRegistrations.length > 0 && tools.registerWork) {
      await Promise.all(
        workRegistrations.map((registration) => tools.registerWork!(registration, newState)),
      );
    }

    persistActivatedTools({
      effectiveManifestMap: buildEffectiveManifestMap(state),
      newState,
      results: toolResults,
      stepCount: state.stepCount,
    });

    // Deferred tools stay out of this: they are alive elsewhere (device /
    // sub-agent) with placeholder rows already written, and cancelling them is
    // a separate concern from settling calls that will never run.
    const pendingTools = aborted ? deferredTools : [...deferredTools, ...clientTools];
    const shouldStop =
      pendingTools.length === 0 &&
      toolResults.some((item) => {
        const stateType = item.data?.state?.type as string | undefined;
        const isLegacyAgentInvocation =
          stateType === 'execSubAgent' || stateType === 'execSubAgents';
        return Boolean(item.data?.stop && !isLegacyAgentInvocation);
      });

    // A host that rebuilds `state.messages` from the DB at every step entry
    // discards this read before the next `call_llm` uses it: about 12% of
    // production full-row message reads (T-15307). Skip it and leave the host
    // to refresh the list if the step stops here instead (`messagesStale`).
    // Keep it when this batch already ends the step (abort, pause, stop) or the host
    // will not rehydrate this working set.
    const skipRead =
      host.transports.messages.rehydratesAtStepEntry === true &&
      !!state.origin?.agentId &&
      !!state.origin?.topicId &&
      !hasNonPersistedMessage(state.messages) &&
      !aborted &&
      !shouldStop &&
      toSettle.length === 0 &&
      pendingTools.length === 0;
    if (skipRead) {
      newState.messagesStale = true;
    } else {
      newState.messages = await rereadMessages(
        host,
        state,
        {
          agentId: state.origin?.agentId,
          groupId: state.origin?.groupId,
          threadId: state.origin?.threadId,
          topicId: state.origin?.topicId,
        },
        { flatten: true, resolveAssetUrls: true },
      );
    }
    newState.lastModified = nowIso();

    if (pendingTools.length > 0) {
      const pauseReason = deferredTools.length > 0 ? 'async_tool' : 'client_tool_execution';

      const paused = await pauseForTools({
        host,
        reason: pauseReason,
        state: newState,
        toolMessageIds: deferredToolMessageIds,
        toolsCalling: pendingTools,
      });

      return {
        events: [...events, ...paused.events],
        newState: paused.newState,
      };
    }

    if (shouldStop) {
      newState.status = 'done';
      return { events, newState };
    }

    return {
      events,
      newState,
      nextContext: {
        payload: {
          // The assistant that emitted this batch — i.e. the previous LLM call.
          // A step is one LLM call, and the batch's tool rows are inline data of
          // that call, so the continuation assistant chains onto the caller and
          // the tools stay its children. Anchoring on a tool row instead makes
          // the spine depend on which tool `Promise.all` happened to settle
          // last, which forks the parent chain and (via the reader's DFS over
          // the parentId forest) strands the other tools after the whole rest of
          // the conversation.
          parentMessageId,
          toolCount: toolsCalling.length,
          toolResults,
        },
        phase: 'tools_batch_result',
        session: {
          eventCount: events.length,
          messageCount: newState.messages.length,
          sessionId: host.operation.operationId,
          status: 'running',
          stepCount: state.stepCount + 1,
        },
      },
    };
  };
