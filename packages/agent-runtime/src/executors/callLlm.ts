import type { ContextReplaySnapshot, ModelFallback } from '@lobechat/types';
import { isEqual } from 'es-toolkit';

import type {
  AgentRuntimeHost,
  ContextBuildOutput,
  LLMAttemptOutput,
  LLMRetryPolicy,
  LLMTrace,
  LLMTransport,
  RuntimeMessageRef,
} from '../transport';
import type {
  AgentEvent,
  AgentInstruction,
  AgentState,
  CallLLMPayload,
  GeneralAgentCompressionRequiredPayload,
  InstructionExecutor,
} from '../types';
import { shouldCompressOnColdCache } from '../utils/coldCacheCompression';
import {
  resolveCompressionCacheSignal,
  resolveLatestRequestGapMs,
} from '../utils/compressionCache';
import { getLlmAttemptCount, withLlmAttemptCount } from '../utils/llmCalls';
import { getLLMRetryDelayMs, shouldRetryLLM } from '../utils/runtimeRetry';
import {
  getCompressibleTokensBeyondTail,
  shouldCompressAfterContextBuild,
} from '../utils/tokenCounter';
import { finalizeCallLlmTurn, persistInterruptedCallLlmResult } from './callLlmFinalizer';

const CONVERSATION_PARENT_MISSING_ERROR_TYPE = 'ConversationParentMissing';

interface LLMCallTransport {
  retryPolicy: LLMRetryPolicy;
  runAttempt: NonNullable<LLMTransport['runAttempt']>;
}

interface PreparedCallLlmInput {
  assistantMessageId: string;
  context: ContextBuildOutput;
  model: string;
  /** Set when this call runs on another model than the one the run asked for. */
  modelFallback?: ModelFallback;
  /** Attempts the requested model already spent on this call before the switch. */
  priorAttempts?: number;
  provider: string;
  state: AgentState;
  stepLabel?: string;
}

/** What a call that failed for good leaves behind, for deciding on another model. */
interface FailedCall {
  interrupted: boolean;
  output?: LLMAttemptOutput;
}

const hasOutput = (output: LLMAttemptOutput | undefined) =>
  !!output &&
  (!!output.content ||
    !!output.thinkingContent ||
    output.imageList.length > 0 ||
    output.toolsCalling.length > 0);

const requireLLMCallTransport = (host: AgentRuntimeHost) => {
  const llm = host.transports.llm;
  if (!llm?.runAttempt) {
    throw new Error('LLMTransport.runAttempt is required for call_llm executor');
  }
  if (!llm.retryPolicy) {
    throw new Error('LLMTransport.retryPolicy is required for call_llm executor');
  }
  return llm as NonNullable<AgentRuntimeHost['transports']['llm']> & LLMCallTransport;
};

const waitForRetry = (delayMs: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, delayMs);
  });

const isOperationInterrupted = async (host: AgentRuntimeHost) => {
  const operationStore = host.transports.operationStore;
  if (!operationStore?.loadState) return false;

  try {
    const latestState = await operationStore.loadState(host.operation.operationId);
    return latestState?.status === 'interrupted';
  } catch (error) {
    console.error('[call_llm] Failed to load operation state for retry guard:', error);
    return false;
  }
};

const runWithTrace = <T>(trace: LLMTrace | undefined, task: () => Promise<T>) =>
  trace ? trace.run(task) : task();

const executePreparedCall = async (
  host: AgentRuntimeHost,
  llm: LLMCallTransport,
  prepared: PreparedCallLlmInput,
  trace?: LLMTrace,
  onFailed?: (failed: FailedCall) => void,
) => {
  const events: AgentEvent[] = [];
  const { priorAttempts = 0 } = prepared;
  const { retryPolicy } = llm;
  const maxAttempts = retryPolicy.maxAttempts(prepared.provider);
  let errorHandled = false;
  let lastOutput: LLMAttemptOutput | undefined;
  let terminalError: unknown;
  let attemptsMade = 0;

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await prepared.context.beforeDispatch?.();
      const execution = await runWithTrace(trace, () =>
        llm.runAttempt({
          assistantMessageId: prepared.assistantMessageId,
          // Attempt records are keyed by this number, so a call on another model keeps counting.
          attempt: priorAttempts + attempt,
          context: prepared.context,
          events,
          maxAttempts: priorAttempts + maxAttempts,
          model: prepared.model,
          onFirstChunk: trace?.onFirstChunk.bind(trace),
          provider: prepared.provider,
          state: prepared.state,
        }),
      );
      lastOutput = execution.output;
      attemptsMade = priorAttempts + attempt;

      if (execution.ok) {
        return await finalizeCallLlmTurn({
          assistantMessageId: prepared.assistantMessageId,
          attempts: attemptsMade,
          contextAccounting: prepared.context.contextAccounting,
          events,
          host,
          model: prepared.model,
          modelFallback: prepared.modelFallback,
          output: execution.output,
          provider: prepared.provider,
          recordResult: trace?.recordResult?.bind(trace),
          shouldReplayAssistantReasoning: prepared.context.replayAssistantReasoning,
          state: prepared.state,
          stepLabel: prepared.stepLabel,
        });
      }

      const { error } = execution;
      const classified = retryPolicy.classifyError(error);
      const retryBudget = retryPolicy.resolveRetryBudget(prepared.provider, error);
      let interrupted = await isOperationInterrupted(host);

      if (!interrupted && shouldRetryLLM(classified.kind, attempt, retryBudget)) {
        const delayMs = getLLMRetryDelayMs(attempt);
        const retryEvent: AgentEvent = {
          data: {
            attempt: attempt + 1,
            delayMs,
            errorType: classified.code,
            kind: classified.kind,
            maxAttempts,
          },
          type: 'stream_retry',
        };
        events.push(retryEvent);

        await retryPolicy.onRetry?.({
          attempt,
          delayMs,
          error: classified,
          maxAttempts,
        });
        await host.transports.stream.publishEvent({
          data: retryEvent.data,
          stepIndex: host.operation.stepIndex,
          type: 'stream_retry',
        });
        await (retryPolicy.waitForRetry ?? waitForRetry)(delayMs);

        interrupted = await isOperationInterrupted(host);
        if (!interrupted) continue;
      }

      errorHandled = true;
      onFailed?.({ interrupted, output: execution.output });
      if (interrupted) {
        await persistInterruptedCallLlmResult({
          assistantMessageId: prepared.assistantMessageId,
          contextAccounting: prepared.context.contextAccounting,
          host,
          output: execution.output,
        });
      }
      await runWithTrace(trace, async () => {
        await retryPolicy.onError?.({
          error,
          events,
          interrupted,
          output: execution.output,
          retryBudget,
        });
      });
      throw withLlmAttemptCount(error, attemptsMade);
    }

    throw withLlmAttemptCount(
      new Error('LLM execution retry loop exited unexpectedly'),
      attemptsMade,
    );
  } catch (error) {
    terminalError = error;
    if (!errorHandled) {
      const interrupted = await isOperationInterrupted(host);
      if (interrupted && lastOutput) {
        await persistInterruptedCallLlmResult({
          assistantMessageId: prepared.assistantMessageId,
          contextAccounting: prepared.context.contextAccounting,
          host,
          output: lastOutput,
        });
      }
      await runWithTrace(trace, async () => {
        await retryPolicy.onError?.({
          error,
          events,
          interrupted,
          output: lastOutput,
        });
      });
    }
    throw withLlmAttemptCount(error, attemptsMade);
  } finally {
    await trace?.close(terminalError);
  }
};

const requireContextBuilder = (host: AgentRuntimeHost) => {
  const context = host.transports.context;
  if (!context) {
    throw new Error('ContextBuilder is required for call_llm executor');
  }
  return context;
};

const assertPreparedCallContext = (
  prepared: Pick<PreparedCallLlmInput, 'context' | 'model' | 'provider' | 'state'>,
  stepIndex: number,
) => {
  if (!prepared.context.resolvedTools) {
    throw new Error('Resolved tools are required for call_llm');
  }

  const messages = prepared.context.messages as Array<{ role?: string }>;
  if (!messages.some((message) => message.role !== 'system')) {
    throw new Error(
      `call_llm produced no non-system messages for ${prepared.provider}/${prepared.model} ` +
        `(topic=${prepared.state.origin?.topicId ?? 'n/a'}, step=${stepIndex}); refusing to dispatch`,
    );
  }
};

const runPreparedCall = async (
  host: AgentRuntimeHost,
  llm: ReturnType<typeof requireLLMCallTransport>,
  prepared: PreparedCallLlmInput,
  onFailed: (failed: FailedCall) => void,
) => {
  assertPreparedCallContext(prepared, host.operation.stepIndex);
  const trace = llm.createTrace?.({
    assistantMessageId: prepared.assistantMessageId,
    context: prepared.context,
    conversationId: prepared.state.origin?.topicId,
    model: prepared.model,
    provider: prepared.provider,
  });
  return executePreparedCall(host, llm, prepared, trace, onFailed);
};

const ASSISTANT_ROLES = new Set(['assistant', 'assistantGroup', 'supervisor']);

/** The model switch the latest reply of the conversation was written under, if any. */
const findConversationFallback = (
  messages: CallLLMPayload['messages'],
  pendingAssistantId?: string,
): ModelFallback | undefined => {
  const latest = (
    messages as { id?: string; metadata?: { modelFallback?: ModelFallback }; role: string }[]
  ).findLast(
    ({ id, role }) =>
      ASSISTANT_ROLES.has(role) && (!pendingAssistantId || id !== pendingAssistantId),
  );
  return latest?.metadata?.modelFallback;
};

/** Asks the host for another model. A failing lookup must not replace the model's own error. */
const resolveModelFallback = async (
  { retryPolicy }: LLMCallTransport,
  { context, model, provider, state }: PreparedCallLlmInput,
  error: unknown,
): Promise<ModelFallback | undefined> => {
  try {
    const target = await retryPolicy.resolveFallback?.({ context, error, model, provider, state });
    if (!target) return;
    if (target.model === model && target.provider === provider) return;

    return {
      from: { model, provider },
      reason: target.reason,
      to: { model: target.model, provider: target.provider },
    };
  } catch (lookupError) {
    console.error('[call_llm] Failed to resolve a fallback model:', lookupError);
  }
};

/**
 * Runs the call once more on another model, with the context rebuilt for what that model
 * supports. When it fails too without any output, the run ends with the first error: that is
 * the one about the model the user picked.
 */
const runFallbackCall = async ({
  build,
  error,
  fallback,
  host,
  llm,
  prepared,
}: {
  build: () => Promise<ContextBuildOutput>;
  error: unknown;
  fallback: ModelFallback;
  host: AgentRuntimeHost;
  llm: ReturnType<typeof requireLLMCallTransport>;
  prepared: PreparedCallLlmInput;
}) => {
  const { from, reason, to } = fallback;
  const priorAttempts = getLlmAttemptCount(error);
  console.warn(
    `[call_llm] ${host.operation.operationId}:${host.operation.stepIndex} moves from ` +
      `${from.provider}/${from.model} to ${to.provider}/${to.model} (${reason})`,
  );

  let failed: FailedCall | undefined;
  try {
    return await runPreparedCall(
      host,
      llm,
      { ...prepared, ...to, context: await build(), modelFallback: fallback, priorAttempts },
      (value) => {
        failed = value;
      },
    );
  } catch (fallbackError) {
    if (failed && (failed.interrupted || hasOutput(failed.output))) throw fallbackError;

    console.error('[call_llm] The fallback model failed too:', fallbackError);
    throw withLlmAttemptCount(error, Math.max(priorAttempts, getLlmAttemptCount(fallbackError)));
  }
};

const createConversationParentMissingError = (parentId: string) => {
  const error = new Error(
    `Conversation parent message ${parentId} no longer exists. It was likely deleted while the operation was running.`,
  );
  Object.assign(error, {
    errorType: CONVERSATION_PARENT_MISSING_ERROR_TYPE,
    parentId,
  });
  return error;
};

const formatErrorEventData = (error: Error & { errorType?: unknown }, phase: string) => ({
  error: error.message,
  errorType: typeof error.errorType === 'string' ? error.errorType : error.name,
  phase,
});

const pickSeedField = (source: object, key: string) => {
  const value = (source as Record<string, unknown>)[key];
  return value === undefined ? undefined : value;
};

/** Epoch ms of a stored creation time; JSON events carry numbers, not `Date`s. */
const toSeedTime = (value: unknown): number | undefined => {
  if (value === null || value === undefined) return;
  const time =
    value instanceof Date ? value.getTime() : new Date(value as number | string).getTime();
  return Number.isFinite(time) ? time : undefined;
};

const buildAssistantMessageSeed = (
  assistantMessage: { id: string },
  seed: object = assistantMessage,
) => ({
  id: assistantMessage.id,
  ...(pickSeedField(seed, 'agentId') !== undefined && {
    agentId: pickSeedField(seed, 'agentId'),
  }),
  ...(toSeedTime(pickSeedField(seed, 'createdAt')) !== undefined && {
    createdAt: toSeedTime(pickSeedField(seed, 'createdAt')),
  }),
  ...(pickSeedField(seed, 'groupId') !== undefined && {
    groupId: pickSeedField(seed, 'groupId'),
  }),
  ...(pickSeedField(seed, 'model') !== undefined && { model: pickSeedField(seed, 'model') }),
  ...(pickSeedField(seed, 'parentId') !== undefined && {
    parentId: pickSeedField(seed, 'parentId'),
  }),
  ...(pickSeedField(seed, 'provider') !== undefined && {
    provider: pickSeedField(seed, 'provider'),
  }),
  ...(pickSeedField(seed, 'role') !== undefined && { role: pickSeedField(seed, 'role') }),
  ...(pickSeedField(seed, 'threadId') !== undefined && {
    threadId: pickSeedField(seed, 'threadId'),
  }),
  ...(pickSeedField(seed, 'topicId') !== undefined && {
    topicId: pickSeedField(seed, 'topicId'),
  }),
});

/**
 * A steer message the server joined into the running turn is created after
 * the step's `step_start` snapshot, so the client has no copy of it. Ship it
 * with `stream_start` (the preflight read already loaded it) so the client
 * shows it above this step's reply instead of only after the step ends.
 */
const buildSteerParentSeed = (parent: RuntimeMessageRef | undefined) => {
  if (parent?.role !== 'user' || !parent.metadata?.steer) return;

  const createdAt = toSeedTime(parent.createdAt);

  return {
    content: parent.content ?? '',
    ...(createdAt !== undefined && { createdAt }),
    id: parent.id,
    metadata: parent.metadata,
    parentId: parent.parentId ?? null,
    role: 'user' as const,
  };
};

/**
 * Package-owned `call_llm` executor entry point.
 *
 * The package prepares and finalizes the turn, including retry, interruption,
 * persistence, and state updates. The host-bound session retains provider
 * policy, model attempt execution, and tracing hooks.
 */
export const callLlm =
  (host: AgentRuntimeHost): InstructionExecutor =>
  async (instruction, state, runtimeContext) => {
    const { operation, transports } = host;
    const contextBuilder = requireContextBuilder(host);
    const llm = requireLLMCallTransport(host);
    const { payload } = instruction as Extract<AgentInstruction, { type: 'call_llm' }>;
    const llmPayload = payload as CallLLMPayload & {
      assistantMessageId?: string;
      parentMessageId?: string;
    };
    const requestedModel = llmPayload.model || state.modelRuntimeConfig?.model;
    const requestedProvider = llmPayload.provider || state.modelRuntimeConfig?.provider;

    if (!requestedModel || !requestedProvider) {
      throw new Error('Model and provider are required for call_llm instruction');
    }

    // The conversation already moved off this model: the content that was refused is still in
    // it, so asking the same model again would only be refused again, and refusals count toward
    // pausing the user's access to that model.
    const knownFallback =
      state.modelFallback ??
      findConversationFallback(llmPayload.messages, llmPayload.assistantMessageId);
    const activeFallback =
      knownFallback?.from.model === requestedModel &&
      knownFallback.from.provider === requestedProvider
        ? knownFallback
        : undefined;
    const { model, provider } = activeFallback?.to ?? {
      model: requestedModel,
      provider: requestedProvider,
    };

    const parentId = llmPayload.parentId || llmPayload.parentMessageId;
    let parentMessage: RuntimeMessageRef | undefined;
    if (parentId) {
      parentMessage = await transports.messages.findById(parentId);
      if (!parentMessage) {
        const error = createConversationParentMissingError(parentId);
        await transports.stream.publishEvent({
          data: formatErrorEventData(error, 'parent_message_preflight'),
          stepIndex: operation.stepIndex,
          type: 'error',
        });
        throw error;
      }
    }

    const existingAssistantMessageId = llmPayload.assistantMessageId;
    // Pre-created placeholders (e.g. sendMessage creates the assistant row
    // before the operation exists) miss the creation-time provenance stamp —
    // merge it here so reused messages carry metadata.operationId too.
    // Best-effort: the stamp is only a tracing aid and must never turn a
    // normal send/resume into an LLM error before streaming starts.
    if (existingAssistantMessageId) {
      try {
        await transports.messages.update(existingAssistantMessageId, {
          metadata: { operationId: operation.operationId },
        });
      } catch (error) {
        console.warn('[call_llm] Failed to stamp operation id provenance:', error);
      }
    }
    const assistantMessage = existingAssistantMessageId
      ? { id: existingAssistantMessageId }
      : await transports.messages.createAssistantMessage(
          {
            agentId: (operation.agentId ?? state.origin?.agentId) as string,
            content: '',
            groupId: state.origin?.groupId ?? undefined,
            // Creation provenance (metadata.operationId): ties the row to the
            // operation that produced it so the id survives client reloads.
            metadata: { operationId: operation.operationId },
            model,
            parentId,
            provider,
            role: 'assistant',
            threadId: state.origin?.threadId,
            topicId: state.origin?.topicId,
          },
          {
            /**
             * Step retries must reuse the same assistant message, while multiple LLM
             * instructions in one step must keep independent messages.
             */
            idempotencyKey:
              `agent-runtime:${operation.operationId}:step:${operation.stepIndex}:` +
              `instruction:${runtimeContext?.instructionIndex ?? 0}:assistant`,
          },
        );

    const assistantMessageSeed = existingAssistantMessageId
      ? ((await transports.messages.findById(existingAssistantMessageId)) ?? assistantMessage)
      : assistantMessage;
    const stepLabel = (instruction as { stepLabel?: string }).stepLabel;
    const steerParentSeed = buildSteerParentSeed(parentMessage);

    const persistedSnapshot = assistantMessageSeed.metadata?.contextReplay as
      ContextReplaySnapshot | undefined;
    const contextReplay = {
      invocationId: assistantMessage.id,
      committedSnapshot: persistedSnapshot,
    };
    let context = await contextBuilder
      .build({
        contextReplay,
        model,
        payload: llmPayload,
        provider,
        state,
      })
      .catch(async (error) => {
        await transports.stream.publishError?.({
          error,
          phase: 'llm_execution',
          stepIndex: operation.stepIndex,
        });
        throw error;
      });

    // Evaluate context compression against the assembled request payload (after
    // system/memory/document injections, tool resolution, and CE trimming) before
    // emitting `stream_start` or committing context replay.
    if (llmPayload.compressionBudget && context.contextAccounting) {
      const checkInput = {
        contextAccounting: context.contextAccounting,
        messages: llmPayload.messages,
        options: llmPayload.compressionBudget,
        previewFileIds: llmPayload.attachmentPreviewFileIds,
      };
      const compressionCheck = shouldCompressAfterContextBuild(checkInput);
      const cache = resolveCompressionCacheSignal({
        messages: llmPayload.messages,
        model,
        pendingAssistantId: assistantMessage.id,
        provider,
      });
      // Below the threshold, an expired cache makes this request resend its whole
      // history at full price; for a long, expensive conversation compress first.
      const compressOnColdCache =
        !compressionCheck.needsCompression &&
        (await shouldCompressOnColdCache({
          cache,
          compressibleTokens: () => getCompressibleTokensBeyondTail(checkInput),
          compressionModel: state.modelRuntimeConfig?.compressionModel,
          compressionTransport: transports.compression,
          latestRequestGapMs: resolveLatestRequestGapMs({
            messages: llmPayload.messages,
            pendingAssistantId: assistantMessage.id,
          }),
          mainModel: { model, provider },
          threshold: compressionCheck.threshold,
          thresholdOptions: llmPayload.compressionBudget,
        }));

      if (compressionCheck.needsCompression || compressOnColdCache) {
        const newState = structuredClone(state);
        // Retain the created/seeded assistant placeholder so the post-compression
        // `call_llm` turn reuses it instead of orphaning an empty row.
        newState.pendingAssistantMessageId = assistantMessage.id;
        // A warm compression rebuilds this exact request and summarizes on top of
        // it, so it needs the payload. A cold one never does — skip carrying the
        // tool list through the serialized step context.
        const { messages: _messages, ...prefixPayload } = llmPayload;

        return {
          events: [],
          newState,
          nextContext: {
            payload: {
              cache,
              ...(compressOnColdCache && { cheapModelOnly: true }),
              currentTokenCount: compressionCheck.currentTokenCount,
              existingSummary: llmPayload.compressionBudget.existingSummary,
              messages: llmPayload.messages,
              parentMessageId: assistantMessage.id,
              ...(cache.warm && {
                prefix: {
                  assistantMessageId: assistantMessage.id,
                  model,
                  payload: prefixPayload,
                  provider,
                },
              }),
            } satisfies GeneralAgentCompressionRequiredPayload,
            phase: 'compression_required',
            session: {
              messageCount: newState.messages.length,
              sessionId: operation.operationId,
              status: 'running',
              stepCount: state.stepCount + 1,
            },
          },
        };
      }
    }

    await transports.stream.publishEvent({
      data: {
        assistantMessage: buildAssistantMessageSeed(assistantMessage, assistantMessageSeed),
        model,
        ...(steerParentSeed && { parentMessage: steerParentSeed }),
        provider,
        ...(stepLabel && { stepLabel }),
      },
      stepIndex: operation.stepIndex,
      type: 'stream_start',
    });

    try {
      if (context.contextReplaySnapshot) {
        if (!transports.messages.commitContextReplay)
          throw new Error('Context snapshots require durable message persistence');
        const winner = await transports.messages.commitContextReplay(
          assistantMessage.id,
          context.contextReplaySnapshot,
        );
        if (!isEqual(winner, { ...context.contextReplaySnapshot, createdBy: winner.createdBy })) {
          context = await contextBuilder.build({
            model,
            payload: llmPayload,
            provider,
            state,
            contextReplay: { invocationId: assistantMessage.id, committedSnapshot: winner },
          });
        }
      }
      const prepared: PreparedCallLlmInput = {
        assistantMessageId: assistantMessage.id,
        context,
        model,
        modelFallback: activeFallback,
        provider,
        state,
        stepLabel,
      };
      let failed: FailedCall | undefined;
      try {
        return await runPreparedCall(host, llm, prepared, (value) => {
          failed = value;
        });
      } catch (error) {
        // One switch per run. A switch away from a model the user no longer uses does not count.
        if (state.modelFallback || activeFallback) throw error;
        // Only a call that showed the user nothing may start over on another model.
        if (!failed || failed.interrupted || hasOutput(failed.output)) throw error;

        const fallback = await resolveModelFallback(llm, prepared, error);
        if (!fallback) throw error;

        return await runFallbackCall({
          build: () =>
            contextBuilder.build({
              contextReplay: {
                committedSnapshot: context.contextReplaySnapshot ?? persistedSnapshot,
                invocationId: assistantMessage.id,
              },
              model: fallback.to.model,
              payload: llmPayload,
              provider: fallback.to.provider,
              state,
            }),
          error,
          fallback,
          host,
          llm,
          prepared,
        });
      }
    } catch (error) {
      await transports.stream.publishError?.({
        error,
        phase: 'llm_execution',
        stepIndex: operation.stepIndex,
      });
      throw error;
    }
  };
