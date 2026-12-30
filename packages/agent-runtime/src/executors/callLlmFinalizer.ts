import type {
  ChatToolPayload,
  MessageContextAccounting,
  MessageMetadata,
  MessagePromptCache,
  MessageToolCall,
  ModelPerformance,
  ModelReasoning,
  ModelUsage,
} from '@lobechat/types';

import { UsageCounter } from '../core/UsageCounter';
import type { AgentRuntimeHost, LLMAttemptOutput } from '../transport';
import type {
  AgentEvent,
  AgentState,
  GeneralAgentCallLLMResultPayload,
  InstructionExecutionResult,
  ToolCallRepeatStopTrigger,
} from '../types';
import { serializePartsForStorage } from '../utils/multimodalContent';
import { sanitizeToolCallArguments } from '../utils/sanitizeToolCallArguments';
import {
  findRepeatedToolCall,
  hasIgnoredToolCallBudget,
  hasRepeatedToolCall,
  hasToolCallBurst,
  TOOL_CALL_BURST_LIMIT,
  TOOL_CALL_REPEAT_LIMIT,
  updateStaleToolCallGuard,
  updateToolCallBudget,
  updateToolCallRepeatGuard,
} from '../utils/toolCallRepeatGuard';
import { findStuckToolError, findStuckToolNoop } from '../utils/toolErrorStreak';

export const VISIBLE_OUTPUT_END_PUBLISHED_STEP_INDEX_METADATA_KEY =
  'visibleOutputEndPublishedStepIndex';

type CallLlmCollectedOutput = Pick<
  LLMAttemptOutput,
  | 'content'
  | 'contentParts'
  | 'hasContentImages'
  | 'hasReasoningImages'
  | 'reasoning'
  | 'reasoningParts'
  | 'thinkingContent'
>;

interface CallLlmMessageMetadata extends MessageMetadata {
  answerSalvagedFromReasoning?: boolean;
  interruptedMidStream?: boolean;
}

interface FinalizeCallLlmTurnInput {
  assistantMessageId: string;
  /** Provider attempts spent on this call, including retries. */
  attempts?: number;
  /** Estimated accounting of the request this turn sent; persisted on the message. */
  contextAccounting?: MessageContextAccounting;
  events: AgentEvent[];
  host: AgentRuntimeHost;
  model: string;
  output: LLMAttemptOutput;
  provider: string;
  recordResult?: (output: LLMAttemptOutput) => Promise<void> | void;
  shouldReplayAssistantReasoning: boolean;
  state: AgentState;
  stepLabel?: string;
}

interface PersistInterruptedCallLlmResultInput {
  assistantMessageId: string;
  contextAccounting?: MessageContextAccounting;
  host: AgentRuntimeHost;
  output: LLMAttemptOutput;
}

const buildMessageMetadata = ({
  answerSalvagedFromReasoning,
  contextAccounting,
  currentStepSpeed,
  currentStepUsage,
  executionSite,
  finishType,
  hasContentImages,
  interruptedMidStream,
  promptCache,
  usageEstimated,
}: {
  answerSalvagedFromReasoning?: boolean;
  contextAccounting?: MessageContextAccounting;
  currentStepSpeed?: ModelPerformance;
  currentStepUsage?: ModelUsage;
  executionSite?: LLMAttemptOutput['executionSite'];
  finishType?: string;
  hasContentImages?: boolean;
  interruptedMidStream?: boolean;
  promptCache?: MessagePromptCache;
  usageEstimated?: boolean;
}): CallLlmMessageMetadata | undefined => {
  const metadata: CallLlmMessageMetadata = {
    ...(currentStepUsage && { ...currentStepUsage, usage: currentStepUsage }),
    ...(currentStepSpeed && { ...currentStepSpeed, performance: currentStepSpeed }),
    ...(contextAccounting && { contextAccounting }),
    ...(promptCache && { promptCache }),
    ...(finishType && { finishType }),
    ...(hasContentImages && { isMultimodal: true }),
    ...(answerSalvagedFromReasoning && { answerSalvagedFromReasoning: true }),
    ...(interruptedMidStream && { interruptedMidStream: true }),
    ...(executionSite && { executionSite }),
    ...(usageEstimated && currentStepUsage && { usageEstimated: true }),
  };

  return Object.keys(metadata).length > 0 ? metadata : undefined;
};

const buildFinalReasoning = (output: CallLlmCollectedOutput): ModelReasoning | undefined => {
  if (output.hasReasoningImages) {
    return {
      content: serializePartsForStorage(output.reasoningParts),
      isMultimodal: true,
    };
  }

  if (output.reasoning) {
    return {
      ...output.reasoning,
      content: output.thinkingContent || output.reasoning.content,
    };
  }

  return output.thinkingContent ? { content: output.thinkingContent } : undefined;
};

const sanitizePersistedTools = (toolsCalling: ChatToolPayload[]) =>
  toolsCalling.length > 0
    ? toolsCalling.map((tool) => ({
        ...tool,
        arguments: sanitizeToolCallArguments(tool.arguments),
      }))
    : undefined;

const sanitizeStateToolCalls = (toolCalls: MessageToolCall[]) => {
  const sanitizedToolCalls = toolCalls
    .filter((toolCall) => !!toolCall.function.name)
    .map((toolCall) => ({
      ...toolCall,
      function: {
        ...toolCall.function,
        arguments: sanitizeToolCallArguments(toolCall.function.arguments),
      },
    }));

  return sanitizedToolCalls.length > 0 ? sanitizedToolCalls : undefined;
};

/**
 * Work display anchor: Work cards render on the FINAL assistant message of a
 * turn (stable across the two-round tool flow), so stamp `metadata.work` only
 * when this LLM step ends the turn — i.e. it emits no new tool calls AND at
 * least one tool ran earlier in this operation (messages after
 * sourceMessageId, the triggering user message). Without the prior-tool check
 * every plain answer would get a work anchor; without the slice the scan
 * would see other turns' tool messages.
 */
const buildWorkAnchor = ({
  operationId,
  output,
  state,
}: {
  operationId: string;
  output: LLMAttemptOutput;
  state: AgentState;
}): MessageMetadata['work'] => {
  if (output.toolsCalling.length > 0 || output.toolCalls.length > 0) return undefined;

  const sourceMessageId = state.origin?.sourceMessageId;
  const sourceMessageIndex =
    typeof sourceMessageId === 'string'
      ? state.messages.findIndex((message) => message.id === sourceMessageId)
      : -1;
  const currentOperationMessages =
    sourceMessageIndex >= 0 ? state.messages.slice(sourceMessageIndex + 1) : [];
  // Tool interaction also hides inside the conversation-flow `assistantGroup`
  // virtual message: the server runtime hydrates `state.messages` from
  // `parse(...).flatList`, where a turn's tool calls and results are nested
  // under `children[].tools` rather than a `role: 'tool'` row or a top-level
  // `tool_calls` array. Missing that shape dropped the Work display anchor —
  // and so the card under the reply — for every server-side run.
  const hasToolInteraction = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    if ('tool_calls' in value && Array.isArray(value.tool_calls) && value.tool_calls.length > 0)
      return true;
    if ('tools' in value && Array.isArray(value.tools) && value.tools.length > 0) return true;
    if ('children' in value && Array.isArray(value.children))
      return value.children.some((child) => hasToolInteraction(child));
    return false;
  };
  const hasPriorToolInteraction = currentOperationMessages.some(
    (message) => message?.role === 'tool' || hasToolInteraction(message),
  );
  if (!hasPriorToolInteraction) return undefined;

  return {
    rootOperationId: operationId,
    ...(typeof sourceMessageId === 'string' && { userMessageId: sourceMessageId }),
  };
};

const persistFinalMessage = async ({
  assistantMessageId,
  contextAccounting,
  host,
  output,
  state,
}: Pick<
  FinalizeCallLlmTurnInput,
  'assistantMessageId' | 'contextAccounting' | 'host' | 'output' | 'state'
>) => {
  const finalContent = output.hasContentImages
    ? serializePartsForStorage(output.contentParts)
    : output.content;
  const finalReasoning = buildFinalReasoning(output);
  // A Stop ends the stream gracefully with `finishReason: 'abort'`, so this is
  // the write a mid-stream Stop lands on: mark it like the error-path partial.
  const aborted = output.finishReason === 'abort';
  const metadata = buildMessageMetadata({
    answerSalvagedFromReasoning: output.answerSalvagedFromReasoning,
    contextAccounting,
    currentStepSpeed: output.speed,
    currentStepUsage: output.usage,
    executionSite: output.executionSite,
    finishType: output.finishReason,
    hasContentImages: output.hasContentImages,
    interruptedMidStream: aborted,
    promptCache: output.promptCache,
    usageEstimated: output.usageEstimated,
  });
  const workAnchor = buildWorkAnchor({
    operationId: host.operation.operationId,
    output,
    state,
  });

  try {
    await host.transports.messages.update(assistantMessageId, {
      // Stopped before any text: keep the placeholder, which renders as stopped
      // (an empty string renders as still loading).
      content: aborted && !finalContent ? undefined : finalContent,
      imageList: output.imageList.length > 0 ? output.imageList : undefined,
      metadata: {
        ...metadata,
        ...(workAnchor && { work: workAnchor }),
        // A row stopped earlier and now written to completion is no longer stopped;
        // the model merges metadata, so the stale marker is cleared explicitly.
        ...(!aborted && { interruptedMidStream: false }),
      },
      observationId: output.observationId,
      reasoning: finalReasoning,
      search: output.grounding,
      tools: sanitizePersistedTools(output.toolsCalling),
      traceId: output.traceId,
    });
  } catch (error) {
    console.error('[call_llm] Failed to update message:', error);
  }

  return finalReasoning;
};

const buildFinalState = ({
  assistantMessageId,
  attempts,
  model,
  output,
  provider,
  shouldReplayAssistantReasoning,
  state,
  stepLabel,
  toolCallRepeatGuard,
  visibleOutputEndPublishedStepIndex,
  finalReasoning,
}: Omit<FinalizeCallLlmTurnInput, 'events' | 'host' | 'recordResult'> & {
  finalReasoning?: ModelReasoning;
  toolCallRepeatGuard: NonNullable<AgentState['toolCallRepeatGuard']>;
  visibleOutputEndPublishedStepIndex?: number;
}): AgentState => {
  const newState = structuredClone(state);
  // Completion must retain the persisted assistant identity even when messages
  // are rehydrated into display groups before the next runtime step.
  newState.metadata = { ...newState.metadata, workAssistantMessageId: assistantMessageId };
  newState.toolCallRepeatGuard = toolCallRepeatGuard;
  newState.messages.push({
    content: output.content,
    id: assistantMessageId,
    model,
    provider,
    reasoning: shouldReplayAssistantReasoning ? finalReasoning : undefined,
    role: 'assistant',
    tool_calls: sanitizeStateToolCalls(output.toolCalls),
  });

  if (output.usage) {
    const { usage, cost } = UsageCounter.accumulateLLM({
      apiCallsDelta: attempts ?? 1,
      cost: newState.cost,
      model,
      modelUsage: output.usage,
      provider,
      usage: newState.usage,
    });

    newState.usage = usage;
    if (cost) newState.cost = cost;
  } else {
    // A successful response may omit usage. The provider attempt still
    // happened, so record it independently of token accumulation instead of
    // dropping it from the LLM-call metric.
    newState.usage = UsageCounter.accumulateAttempts(newState.usage, Math.max(attempts ?? 1, 1));
  }

  if (stepLabel || visibleOutputEndPublishedStepIndex !== undefined) {
    const stateMetadata = { ...newState.metadata };
    if (stepLabel) stateMetadata._stepLabel = stepLabel;
    if (visibleOutputEndPublishedStepIndex !== undefined) {
      stateMetadata[VISIBLE_OUTPUT_END_PUBLISHED_STEP_INDEX_METADATA_KEY] =
        visibleOutputEndPublishedStepIndex;
    }
    newState.metadata = stateMetadata;
  }

  return newState;
};

export const finalizeCallLlmTurn = async ({
  assistantMessageId,
  attempts,
  contextAccounting,
  events,
  host,
  model,
  output,
  provider,
  recordResult,
  shouldReplayAssistantReasoning,
  state,
  stepLabel,
}: FinalizeCallLlmTurnInput): Promise<InstructionExecutionResult> => {
  const { operation, transports } = host;
  const repeatCounts = updateToolCallRepeatGuard(state.toolCallRepeatGuard, output.toolsCalling);
  const repeated = hasRepeatedToolCall(repeatCounts);
  // Same stop for a turn that asks for more calls than the burst limit: the
  // calls differ, but nothing legitimate fans out that wide, and dispatching
  // them would hit a real service once per call.
  const burst = hasToolCallBurst(output.toolsCalling);
  // Calls past an API's `maxCallsPerOperation` are normally answered with a
  // rejected tool result by the agent (see `overBudgetToolCalls` below), so
  // the model can still answer. A model that keeps asking after that feedback
  // gets the same stop as a repeated call.
  const budget = updateToolCallBudget(state, output.toolsCalling);
  // Calls that keep returning the same result with nothing new in between —
  // including a model alternating between two reads, which the consecutive
  // count above never sees — get the same rejected-result treatment.
  const staleGuard = updateStaleToolCallGuard(
    state,
    output.toolsCalling,
    new Set(budget.overBudgetCalls.map(({ toolCalling }) => toolCalling.id)),
  );
  const rejectedCalls = [
    ...budget.overBudgetCalls.map((call) => ({ ...call, kind: 'budget' as const })),
    ...staleGuard.staleCalls.map((call) => ({ ...call, kind: 'stale' as const })),
  ];
  const overBudgetRounds =
    rejectedCalls.length > 0 ? (state.toolCallRepeatGuard?.overBudgetRounds ?? 0) + 1 : 0;
  const budgetIgnored = hasIgnoredToolCallBudget(overBudgetRounds);
  // An API that kept failing (same or varied error) or repeating an explicit
  // no-op while arguments varied or stale reads interleaved: the argument-keyed
  // counts above never see it.
  const stuckError = findStuckToolError(
    state.toolCallRepeatGuard,
    output.toolsCalling,
    staleGuard.staleResults,
    staleGuard.novelResults,
    staleGuard.visibleResultKeys,
  );
  const stuckNoop = findStuckToolNoop(
    state.toolCallRepeatGuard,
    output.toolsCalling,
    staleGuard.staleResults,
    staleGuard.novelResults,
    staleGuard.visibleResultKeys,
  );
  const aborted = output.finishReason === 'abort';
  const stoppedByRepeatLimit =
    !aborted &&
    (repeated ||
      burst ||
      !!stuckError ||
      !!stuckNoop ||
      !!staleGuard.compactionThrashCall ||
      !!staleGuard.optimisticStaleStopCall ||
      !!staleGuard.guiStaleStopCall ||
      budgetIgnored);

  let stopTrigger: ToolCallRepeatStopTrigger | undefined = state.toolCallRepeatGuard?.stopTrigger;
  let stoppedTool: string | undefined = state.toolCallRepeatGuard?.stoppedTool;
  let stoppedReason: string | undefined = state.toolCallRepeatGuard?.stoppedReason;

  if (stoppedByRepeatLimit) {
    if (repeated) {
      const repeatedTool =
        findRepeatedToolCall(repeatCounts, output.toolsCalling) ?? output.toolsCalling[0];
      stopTrigger = 'exact_repeat';
      stoppedTool = repeatedTool ? `${repeatedTool.identifier}/${repeatedTool.apiName}` : undefined;
      stoppedReason = `Stopped after the same tool call was requested ${TOOL_CALL_REPEAT_LIMIT} consecutive times.`;
    } else if (burst) {
      const firstTool = output.toolsCalling[0];
      stopTrigger = 'burst_limit';
      stoppedTool = firstTool ? `${firstTool.identifier}/${firstTool.apiName}` : undefined;
      stoppedReason = `Stopped after ${output.toolsCalling.length} tool calls were requested in one turn (limit ${TOOL_CALL_BURST_LIMIT}).`;
    } else if (stuckError) {
      stopTrigger = 'error_streak';
      stoppedTool = `${stuckError.identifier}/${stuckError.apiName}`;
      stoppedReason = stuckError.sameError
        ? `Stopped after ${stuckError.apiName} failed ${stuckError.count} times in a row with the same error.`
        : `Stopped after ${stuckError.apiName} failed ${stuckError.count} times in a row with no new progress.`;
    } else if (stuckNoop) {
      stopTrigger = 'noop_loop';
      stoppedTool = `${stuckNoop.identifier}/${stuckNoop.apiName}`;
      stoppedReason = `Stopped after ${stuckNoop.apiName} repeated a no-op (${stuckNoop.reason}) ${stuckNoop.count} times in a row with no new progress.`;
    } else if (staleGuard.compactionThrashCall) {
      stopTrigger = 'compaction_thrash';
      stoppedTool = `${staleGuard.compactionThrashCall.identifier}/${staleGuard.compactionThrashCall.apiName}`;
      stoppedReason = `Stopped after ${staleGuard.compactionThrashCall.apiName} kept repeating the same unchanged call across ${staleGuard.compactionThrashCall.count} context compactions.`;
    } else if (staleGuard.optimisticStaleStopCall) {
      stopTrigger = 'stale_result';
      stoppedTool = `${staleGuard.optimisticStaleStopCall.identifier}/${staleGuard.optimisticStaleStopCall.apiName}`;
      stoppedReason = `Stopped after ${staleGuard.optimisticStaleStopCall.apiName} repeated the same update ${staleGuard.optimisticStaleStopCall.count} times in a row with unchanged normalized results.`;
    } else if (staleGuard.guiStaleStopCall) {
      stopTrigger = 'stale_result';
      stoppedTool = `${staleGuard.guiStaleStopCall.identifier}/${staleGuard.guiStaleStopCall.apiName}`;
      stoppedReason = `Stopped after ${staleGuard.guiStaleStopCall.apiName} targeted the same screen region ${staleGuard.guiStaleStopCall.count} times with unchanged results.`;
    } else {
      const firstRejected = rejectedCalls[0];
      stopTrigger = firstRejected.kind === 'stale' ? 'stale_result' : 'budget_exceeded';
      stoppedTool = `${firstRejected.toolCalling.identifier}/${firstRejected.toolCalling.apiName}`;
      stoppedReason =
        firstRejected.kind === 'stale'
          ? `Stopped after ${firstRejected.toolCalling.apiName} kept being called with the same arguments although it returned the same result each time.`
          : `Stopped after ${firstRejected.toolCalling.apiName} kept being called past its limit of ${firstRejected.limit} calls.`;
    }
  }

  const deliveredPendingGuidance = !aborted && Boolean(state.toolCallRepeatGuard?.pendingGuidance);
  const softGuidanceCount =
    (state.toolCallRepeatGuard?.softGuidanceCount ?? 0) + (deliveredPendingGuidance ? 1 : 0);
  const nextPendingGuidance = aborted
    ? state.toolCallRepeatGuard?.pendingGuidance
    : !stoppedByRepeatLimit && output.toolsCalling.length > 0
      ? staleGuard.staleGuidance
      : undefined;

  // Carried on the state so the terminal reason can name this stop. Sticky once
  // set: later turns emit no tool calls, and `updateToolCallRepeatGuard` resets
  // its counts on those, which would otherwise erase the only trace of why the
  // run ended.
  const toolCallRepeatGuard = {
    ...repeatCounts,
    ...(Object.keys(budget.apiCalls).length > 0 && { apiCalls: budget.apiCalls }),
    ...(state.toolCallRepeatGuard?.compactions && {
      compactions: state.toolCallRepeatGuard.compactions,
    }),
    ...(state.toolCallRepeatGuard?.errorStreaks && {
      errorStreaks: state.toolCallRepeatGuard.errorStreaks,
    }),
    ...(state.toolCallRepeatGuard?.noopStreaks && {
      noopStreaks: state.toolCallRepeatGuard.noopStreaks,
    }),
    ...(overBudgetRounds > 0 && { overBudgetRounds }),
    ...(nextPendingGuidance && { pendingGuidance: nextPendingGuidance }),
    ...(state.toolCallRepeatGuard?.recentSuccessHashes && {
      recentSuccessHashes: state.toolCallRepeatGuard.recentSuccessHashes,
    }),
    ...(staleGuard.novelResults > 0 && { novelResults: staleGuard.novelResults }),
    ...(softGuidanceCount > 0 && { softGuidanceCount }),
    ...(Object.keys(staleGuard.staleResults).length > 0 && {
      staleResults: staleGuard.staleResults,
    }),
    // Nothing is dispatched once the turn is stopped, so nothing to read back.
    ...(!stoppedByRepeatLimit &&
      staleGuard.pendingCallIds.length > 0 && { pendingCallIds: staleGuard.pendingCallIds }),
    ...((stoppedByRepeatLimit || state.toolCallRepeatGuard?.stoppedByRepeatLimit) && {
      stoppedByRepeatLimit: true,
      ...(stopTrigger && { stopTrigger }),
      ...(stoppedTool && { stoppedTool }),
      ...(stoppedReason && { stoppedReason }),
    }),
  };
  const finalizedOutput = stoppedByRepeatLimit
    ? {
        ...output,
        content: stoppedReason!,
        finishReason: 'tool_call_repeat_limit',
        toolCalls: [],
        toolsCalling: [],
      }
    : output;

  events.push({
    result: {
      content: finalizedOutput.content,
      finishReason: finalizedOutput.finishReason,
      reasoning: finalizedOutput.thinkingContent,
      tool_calls: finalizedOutput.toolCalls,
      usage: finalizedOutput.usage,
    },
    type: 'llm_result',
  });

  await transports.stream.publishEvent({
    data: {
      finalContent: finalizedOutput.content,
      grounding: finalizedOutput.grounding,
      ...(stepLabel && { stepLabel }),
      imageList: finalizedOutput.imageList.length > 0 ? finalizedOutput.imageList : undefined,
      reasoning: finalizedOutput.thinkingContent || undefined,
      toolsCalling: finalizedOutput.toolsCalling,
      usage: finalizedOutput.usage,
    },
    stepIndex: operation.stepIndex,
    type: 'stream_end',
  });

  let visibleOutputEndPublishedStepIndex: number | undefined;
  const canPublishEarlyFinalAnswerVisibleEnd =
    operation.allowEarlyFinalAnswerVisibleOutputEnd ?? true;
  if (
    canPublishEarlyFinalAnswerVisibleEnd &&
    finalizedOutput.finishReason !== 'abort' &&
    finalizedOutput.toolsCalling.length === 0 &&
    finalizedOutput.toolCalls.length === 0
  ) {
    try {
      await transports.stream.publishEvent({
        data: { reason: 'final_answer' },
        stepIndex: operation.stepIndex,
        type: 'visible_output_end',
      });
      visibleOutputEndPublishedStepIndex = operation.stepIndex;
    } catch (error) {
      console.error('Failed to publish visible_output_end:', error);
    }
  }

  const finalReasoning = await persistFinalMessage({
    assistantMessageId,
    contextAccounting,
    host,
    output: finalizedOutput,
    state,
  });
  const newState = buildFinalState({
    assistantMessageId,
    attempts,
    finalReasoning,
    model,
    output: finalizedOutput,
    provider,
    shouldReplayAssistantReasoning,
    state,
    stepLabel,
    toolCallRepeatGuard,
    visibleOutputEndPublishedStepIndex,
  });

  await recordResult?.(finalizedOutput);

  if (finalizedOutput.finishReason === 'abort') {
    return {
      events,
      newState,
      nextContext: {
        payload: {
          hasToolsCalling: finalizedOutput.toolsCalling.length > 0,
          parentMessageId: assistantMessageId,
          reason: 'user_cancelled',
          result: { content: finalizedOutput.content, tool_calls: finalizedOutput.toolCalls },
          toolsCalling: finalizedOutput.toolsCalling,
        },
        phase: 'human_abort',
        session: {
          eventCount: events.length,
          messageCount: newState.messages.length,
          sessionId: operation.operationId,
          status: 'running',
          stepCount: state.stepCount + 1,
        },
        stepUsage: finalizedOutput.usage,
      },
    };
  }

  return {
    events,
    newState,
    nextContext: {
      payload: {
        hasToolsCalling: finalizedOutput.toolsCalling.length > 0,
        parentMessageId: assistantMessageId,
        // Only meaningful while the calls are still on the turn: a stop above
        // already dropped them.
        ...(!stoppedByRepeatLimit &&
          rejectedCalls.length > 0 && {
            overBudgetToolCalls: rejectedCalls.map(({ kind, limit, toolCalling }) => ({
              id: toolCalling.id,
              ...(kind === 'stale' && { kind }),
              limit,
            })),
          }),
        result: { content: finalizedOutput.content, tool_calls: finalizedOutput.toolCalls },
        toolsCalling: finalizedOutput.toolsCalling,
      } as GeneralAgentCallLLMResultPayload,
      phase: 'llm_result',
      session: {
        eventCount: events.length,
        messageCount: newState.messages.length,
        sessionId: operation.operationId,
        status: 'running',
        stepCount: state.stepCount + 1,
      },
      stepUsage: finalizedOutput.usage,
    },
  };
};

export const persistInterruptedCallLlmResult = async ({
  assistantMessageId,
  contextAccounting,
  host,
  output,
}: PersistInterruptedCallLlmResultInput): Promise<void> => {
  if (!output.content && !output.thinkingContent && output.toolsCalling.length === 0) return;

  try {
    await host.transports.messages.update(assistantMessageId, {
      content: output.content,
      metadata: buildMessageMetadata({
        contextAccounting,
        currentStepSpeed: output.speed,
        currentStepUsage: output.usage,
        executionSite: output.executionSite,
        interruptedMidStream: true,
        promptCache: output.promptCache,
        usageEstimated: output.usageEstimated,
      }),
      reasoning: output.thinkingContent ? { content: output.thinkingContent } : undefined,
      tools: sanitizePersistedTools(output.toolsCalling),
    });
  } catch (error) {
    console.error('[call_llm] Failed to persist interrupted output:', error);
  }
};
