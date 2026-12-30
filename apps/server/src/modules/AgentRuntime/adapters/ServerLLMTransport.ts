import { randomBytes } from 'node:crypto';

import type {
  BlobStore,
  ContextBuildOutput,
  LLMAttemptExecution,
  LLMAttemptInput,
  LLMAttemptOutput,
  LLMCallErrorInput,
  LLMContextStreamInput,
  LLMRetryInput,
  LLMRetryPolicy,
  LLMStreamHandlers,
  LLMStreamPayload,
  LLMStreamResult,
  LLMTrace,
  LLMTraceInput,
  LLMTransport,
} from '@lobechat/agent-runtime';
import {
  resolveLLMMaxAttempts,
  resolveLLMRetryBudget,
  shouldRetryLLM,
} from '@lobechat/agent-runtime';
import { BRANDING_PROVIDER } from '@lobechat/business-const';
import {
  type ChatMethodOptions,
  type ChatStreamPayload,
  consumeStreamUntilDone,
  ModelEmptyError,
  ModelOutputLimitError,
  type ModelRuntime,
  type ModelRuntimeDiagnostics,
} from '@lobechat/model-runtime';
import {
  context as otelContext,
  SpanKind,
  SpanStatusCode,
  trace as otelTrace,
} from '@lobechat/observability-otel/api';
import {
  buildChatRequestAttributes,
  buildChatResponseAttributes,
  chatSpanName,
  tracer as agentRuntimeTracer,
} from '@lobechat/observability-otel/modules/agent-runtime';
import { AgentRuntimeErrorType, RequestTrigger, shareSpendOrigin } from '@lobechat/types';
import { type AiModelConfig } from 'model-bank';
import { isProviderAcceptDeploymentName } from 'model-bank/modelProviders';

import { AiModelModel } from '@/database/models/aiModel';
import { AiProviderModel } from '@/database/models/aiProvider';
import {
  initModelRuntimeFromDB,
  type ProviderConfigSnapshot,
  resolveProviderResponseApiMode,
  resolveServerModel,
} from '@/server/modules/ModelRuntime';
import { noteLlmRetry, startLlmCallObservation } from '@/server/utils/agentLoopObservation';

import type { RuntimeExecutorContext } from '../context';
import { log, sleep } from '../executorHelpers';
import { classifyLLMError } from '../llmErrorClassification';
import {
  createClientLlmExecutorUnavailableError,
  isClientLlmRelayError,
  resolveLlmRelayRetryBudget,
} from '../llmRelay/errors';
import { buildLlmRelayCallId } from '../llmRelay/protocol';
import { RelayModelRuntime } from '../llmRelay/RelayModelRuntime';
import type { LlmExecutionSite } from '../llmRelay/resolveLlmExecutionSite';
import { resolveLlmExecutionSite } from '../llmRelay/resolveLlmExecutionSite';
import { getAgentRuntimeRedisClient } from '../redis';
import type { IStreamEventManager } from '../types';
import {
  chatUnderWatch,
  isDocumentRequest,
  isProviderResponseTimeoutError,
  watchModelResponse,
} from './modelResponseWatch';
import { reportModelWait } from './modelWaitReporter';
import { createServerCallLlmAttempt, isLlmStepTimeoutError } from './serverCallLlmAttempt';
import { resolveStepMaxTokens } from './stepOutputCap';

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return JSON.stringify(error);
};

const SERVER_LLM_RETRY_POLICY = {
  noRetryProviders: [BRANDING_PROVIDER],
};

/** The platform's own provider tries several channels in one call and times each itself. */
const isWatchedProvider = (provider: string) => provider !== BRANDING_PROVIDER;

const NETWORK_EMPTY_COMPLETION_MAX_RETRIES = 3;
const NETWORK_EMPTY_COMPLETION_MAX_ATTEMPTS = NETWORK_EMPTY_COMPLETION_MAX_RETRIES + 1;
const ZERO_COST_STREAM_INTERRUPTION_MAX_RETRIES = NETWORK_EMPTY_COMPLETION_MAX_RETRIES;

/**
 * Strict zero-output, zero-billing check for retrying an interrupted stream.
 * Mirrors the anti-double-billing redline of `isRetryableNetworkEmptyCompletion`:
 * no text, no reasoning, no image, no tool call, no grounding, no output tokens,
 * no `usage.cost`, and no aggregator `providerReportedCost`. Once any output or
 * billable usage has been observed, the attempt MUST NOT retry.
 */
const hasZeroOutputAndZeroBilling = (output: LLMAttemptOutput): boolean => {
  const hasImages =
    output.hasContentImages ||
    output.hasReasoningImages ||
    output.imageList.length > 0 ||
    output.contentParts.some((part) => part.type === 'image') ||
    output.reasoningParts.some((part) => part.type === 'image');

  return (
    output.content.length === 0 &&
    output.thinkingContent.length === 0 &&
    !hasImages &&
    output.toolCalls.length === 0 &&
    output.toolsCalling.length === 0 &&
    output.grounding == null &&
    output.providerReportedCost === undefined &&
    output.usage?.cost === undefined &&
    output.usage?.totalOutputTokens === undefined
  );
};

const isProviderStreamInterruptedError = (error: unknown): boolean =>
  classifyLLMError(error).code === AgentRuntimeErrorType.ProviderStreamInterrupted;

/**
 * A stream that died on the transport before the model produced anything: no
 * content, no reasoning, no image, no tool call and — decisively — neither cost
 * nor output tokens, so the attempt billed nothing.
 *
 * `ModelEmptyCompletion` is non-retryable by spec precisely because "a retry is
 * a new, potentially billable provider request". That reasoning is what these
 * diagnostics rule out, which is why this narrow shape may retry while every
 * other empty completion still surfaces immediately.
 *
 * Deliberately provider-independent: the zero-output, zero-cost diagnostics
 * carry the whole safety argument on their own. A BYOK stream dropping
 * mid-flight is the same failure, and nothing about a first-party route makes
 * an unbilled network drop more retryable than a third-party one.
 */
const isRetryableNetworkEmptyCompletion = (error: unknown) => {
  if (!(error instanceof ModelEmptyError)) return false;

  const diagnostics = error.diagnostics;
  return (
    diagnostics?.finishReason === 'network_error' &&
    diagnostics.contentLength === 0 &&
    diagnostics.reasoningLength === 0 &&
    diagnostics.imageCount === 0 &&
    diagnostics.toolCallCount === 0 &&
    diagnostics.cost === undefined &&
    diagnostics.outputTokens === undefined
  );
};

class ServerLLMRetryPolicy implements LLMRetryPolicy {
  private readonly nonRetryableBilledStreamInterruptions = new WeakSet<object>();
  private readonly retryableZeroCostStreamInterruptions = new WeakSet<object>();

  constructor(private readonly ctx: RuntimeExecutorContext) {}

  /**
   * Record whether a `ProviderStreamInterrupted` attempt obeyed the strict
   * zero-output, zero-billing redline. Only zero-cost interruptions may retry;
   * interruptions after any output or billing are forced non-retryable across
   * all providers to prevent double billing.
   */
  recordStreamInterruptionRetryability(error: unknown, output: LLMAttemptOutput) {
    if (typeof error !== 'object' || error === null) return;
    if (!isProviderStreamInterruptedError(error)) return;

    if (hasZeroOutputAndZeroBilling(output)) {
      this.retryableZeroCostStreamInterruptions.add(error);
    } else {
      this.nonRetryableBilledStreamInterruptions.add(error);
    }
  }

  private isNonRetryableBilledStreamInterruption(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      this.nonRetryableBilledStreamInterruptions.has(error)
    );
  }

  private isRetryableZeroCostStreamInterruption(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      this.retryableZeroCostStreamInterruptions.has(error)
    );
  }

  classifyError(error: unknown) {
    const classified = classifyLLMError(error);
    if (this.isNonRetryableBilledStreamInterruption(error)) {
      return { ...classified, kind: 'stop' as const };
    }
    return isRetryableNetworkEmptyCompletion(error) ||
      this.isRetryableZeroCostStreamInterruption(error)
      ? { ...classified, kind: 'retry' as const }
      : classified;
  }

  /**
   * The executor fixes the attempt ceiling before any error exists, so it has to
   * leave room for the error-driven network-empty budget below. Providers that
   * already allow more keep their own ceiling; only a no-retry provider is
   * lifted, and `resolveRetryBudget` still refuses every other error of theirs
   * at the first attempt.
   */
  maxAttempts(provider: string) {
    return Math.max(
      resolveLLMMaxAttempts(provider, SERVER_LLM_RETRY_POLICY),
      NETWORK_EMPTY_COMPLETION_MAX_ATTEMPTS,
    );
  }

  onError({ error }: LLMCallErrorInput) {
    console.error(
      `[StreamingLLMExecutor][${this.ctx.operationId}:${this.ctx.stepIndex}] LLM execution failed:`,
      error,
    );
  }

  onRetry({ attempt, delayMs, error, maxAttempts }: LLMRetryInput) {
    log(
      '[%s:%d] LLM call failed with kind=%s (attempt %d/%d), retrying in %dms ...',
      this.ctx.operationId,
      this.ctx.stepIndex,
      error.kind,
      attempt,
      maxAttempts,
      delayMs,
    );
  }

  resolveRetryBudget(provider: string, error: unknown) {
    if (this.isNonRetryableBilledStreamInterruption(error)) return 0;
    if (isRetryableNetworkEmptyCompletion(error)) return NETWORK_EMPTY_COMPLETION_MAX_RETRIES;
    if (this.isRetryableZeroCostStreamInterruption(error)) {
      return ZERO_COST_STREAM_INTERRUPTION_MAX_RETRIES;
    }
    return (
      resolveLlmRelayRetryBudget(error) ?? resolveLLMRetryBudget(provider, SERVER_LLM_RETRY_POLICY)
    );
  }

  async waitForRetry(delayMs: number): Promise<void> {
    await sleep(delayMs);
  }
}

/**
 * The streaming mode the request really uses: the built context carries the
 * agent's chat-config decision (with an explicit operation-level `stream`
 * already folded in), so the payload and the trace must read the same value.
 */
const resolveRequestStream = (
  ctx: RuntimeExecutorContext,
  context: ContextBuildOutput | undefined,
): boolean => {
  const fromContext = (context?.modelParameters as { stream?: boolean } | undefined)?.stream;
  return fromContext ?? ctx.stream ?? true;
};

class ServerLLMTrace implements LLMTrace {
  private readonly chatContext: ReturnType<typeof otelTrace.setSpan>;
  private readonly chatSpan: ReturnType<typeof agentRuntimeTracer.startSpan>;
  private firstChunkAt?: number;
  private readonly llmStartTime = Date.now();
  /** TTFT, stream and finalize time, model and tokens for the step's log line. */
  private readonly observation: ReturnType<typeof startLlmCallObservation>;
  private readonly operationLogId: string;

  constructor(
    private readonly ctx: RuntimeExecutorContext,
    input: LLMTraceInput,
  ) {
    this.operationLogId = `${ctx.operationId}:${ctx.stepIndex}`;
    this.observation = startLlmCallObservation({ model: input.model, provider: input.provider });
    log(
      '[%s][call_llm] Starting operation with prepared assistant message: %s',
      this.operationLogId,
      input.assistantMessageId,
    );

    this.chatSpan = agentRuntimeTracer.startSpan(chatSpanName(input.model), {
      attributes: buildChatRequestAttributes({
        conversationId: input.conversationId,
        operationId: ctx.operationId,
        provider: input.provider,
        requestModel: input.model,
        stepIndex: ctx.stepIndex,
        stream: resolveRequestStream(ctx, input.context),
      }),
      kind: SpanKind.CLIENT,
    });
    this.chatContext = otelTrace.setSpan(otelContext.active(), this.chatSpan);
  }

  close(error?: unknown) {
    if (error) {
      this.chatSpan.recordException(error as Error);
      this.chatSpan.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    this.chatSpan.end();
    this.observation?.close();
  }

  onFirstChunk() {
    this.observation?.firstChunk();
    if (this.firstChunkAt === undefined) {
      this.firstChunkAt = Date.now() - this.llmStartTime;
    }
  }

  recordResult(output: LLMAttemptOutput) {
    this.observation?.result(output);
    return this.run(async () => {
      log('[%s] call_llm completed', this.operationLogId);
      this.chatSpan.setAttributes(
        buildChatResponseAttributes({
          cacheReadInputTokens: output.usage?.inputCachedTokens,
          finishReasons: output.finishReason ? [output.finishReason] : undefined,
          inputTokens: output.usage?.totalInputTokens,
          outputTokens: output.usage?.totalOutputTokens,
          reasoningOutputTokens: output.usage?.outputReasoningTokens,
          timeToFirstChunkMs: this.firstChunkAt,
        }),
      );
    });
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    return otelContext.with(this.chatContext, task);
  }
}

/**
 * The step's stream manager, with every chunk it re-publishes for a relayed
 * attempt tagged by the attempt's call id, so the executor client can skip
 * the echo of output it already rendered locally.
 */
const tagRelayChunks = (streamManager: IStreamEventManager, callId: string): IStreamEventManager =>
  new Proxy(streamManager, {
    get(target, property, receiver) {
      if (property === 'publishStreamChunk') {
        const publish: IStreamEventManager['publishStreamChunk'] = (operationId, stepIndex, data) =>
          target.publishStreamChunk(operationId, stepIndex, { ...data, relayCallId: callId });
        return publish;
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

/**
 * Server {@link LLMTransport} adapter — wraps model-runtime streaming and
 * returns the aggregated content/usage that package executors need.
 */
export class ServerLLMTransport implements LLMTransport {
  readonly retryPolicy: ServerLLMRetryPolicy;

  private readonly executionSitePromises = new Map<string, Promise<LlmExecutionSite>>();

  /**
   * Provider-level Responses API preference (`ai_providers.config.enableResponseApi`),
   * resolved once per provider. The run's attempts share it, exactly like
   * {@link modelRuntimePromises} — a gateway run makes the provider call here, so
   * without it the browser-side `apiMode` never reaches the wire.
   */
  private readonly responseApiModePromises = new Map<
    string,
    ReturnType<ServerLLMTransport['loadResponseApiMode']>
  >();

  private readonly modelRuntimePromises = new Map<
    string,
    ReturnType<ServerLLMTransport['createModelRuntime']>
  >();

  /**
   * One raw `ai_providers` row read per provider for this request, shared by
   * runtime initialization and the Responses API preference lookup. The
   * keyVaults stay encrypted until `initModelRuntimeFromDB` decrypts them.
   */
  private readonly providerConfigPromises = new Map<
    string,
    Promise<ProviderConfigSnapshot | undefined>
  >();

  /**
   * Deployment names the live catalog resolved for a run's model, per
   * provider:model. The run's attempts share one resolution (retries included)
   * instead of paying a catalog read per attempt; a resolution failure is not
   * cached — a later attempt may succeed after a transient catalog error.
   */
  private readonly resolvedDeploymentNames = new Map<string, Promise<string | undefined>>();

  /**
   * Output of the latest relayed attempt that failed after producing some,
   * per assistant message. A re-dispatch that never gets claimed (the tab that
   * ran the attempt is gone) ends the step with nothing of its own to keep.
   */
  private readonly relayPartials = new Map<
    string,
    Pick<LLMAttemptExecution['output'], 'content' | 'thinkingContent'>
  >();

  private relayStreamCount = 0;

  private summaryCount = 0;

  /** Keeps a redriven step's call ids apart from the execution it replaces. */
  private readonly relayGeneration = randomBytes(6).toString('base64url');

  constructor(
    private readonly ctx: RuntimeExecutorContext,
    private readonly blobStore?: BlobStore,
  ) {
    this.retryPolicy = new ServerLLMRetryPolicy(ctx);
  }

  createTrace(input: LLMTraceInput): LLMTrace {
    return new ServerLLMTrace(this.ctx, input);
  }

  async runAttempt(input: LLMAttemptInput): Promise<LLMAttemptExecution> {
    // Not in `onRetry`: a run can be stopped while it waits for the next attempt.
    if (input.attempt > 1) noteLlmRetry();
    const site = await this.getExecutionSite(input.provider, input.state);

    if (site.site === 'unavailable') {
      throw createClientLlmExecutorUnavailableError(input.provider, site.reason);
    }

    const callId = this.llmCallId(input.attempt);
    if (site.site === 'client') {
      const relayRuntime = this.createRelayRuntime(input.provider, site, {
        assistantMessageId: input.assistantMessageId,
        attempt: input.attempt,
        callId,
      });
      const execution = await this.runAttemptWithRuntime(input, relayRuntime, {
        ...this.ctx,
        streamManager: tagRelayChunks(this.ctx.streamManager, callId),
      });
      execution.output.executionSite = 'client';
      if (relayRuntime.result.usageEstimated) execution.output.usageEstimated = true;

      if (!execution.ok) await this.keepRelayPartialOnTerminalError(input, execution);
      return execution;
    }

    const modelRuntime = await this.getModelRuntime(input.provider);
    const execution = await this.runAttemptWithRuntime(input, modelRuntime, this.ctx, {
      enforceInvocationDeadline: true,
      llmCallId: callId,
      watchResponse: isWatchedProvider(input.provider),
    });
    if (
      !execution.ok &&
      (isLlmStepTimeoutError(execution.error) ||
        isProviderResponseTimeoutError(execution.error) ||
        execution.error instanceof ModelOutputLimitError)
    ) {
      await this.keepPartialOnCutOff(input, execution);
    }
    return execution;
  }

  private llmCallId(attempt: number) {
    return buildLlmRelayCallId(
      this.ctx.operationId,
      this.ctx.stepIndex,
      this.relayGeneration,
      attempt,
    );
  }

  /**
   * A call stopped at the invocation deadline, because its provider went silent, or
   * by its output limit while still thinking, already streamed its reasoning and text to the user. Keep
   * it on the message, marked as cut short, instead of replacing it with only
   * the error.
   */
  private async keepPartialOnCutOff(
    input: LLMAttemptInput,
    execution: Extract<LLMAttemptExecution, { ok: false }>,
  ) {
    const messageId = input.assistantMessageId;
    const { content, thinkingContent } = execution.output;
    if (!messageId || (!content && !thinkingContent)) return;

    try {
      await this.ctx.messageModel.update(messageId, {
        content,
        metadata: { interruptedMidStream: true } as any,
        ...(thinkingContent && { reasoning: { content: thinkingContent } }),
      });
    } catch (error) {
      console.error(
        '[ServerLLMTransport] Failed to keep the partial output of a cut-off call:',
        error,
      );
    }
  }

  async stream(
    payload: LLMStreamPayload,
    handlers?: Parameters<LLMTransport['stream']>[1],
  ): Promise<LLMStreamResult> {
    const { onDevice, runtime, state, watched } = await this.createStreamRuntime(payload.provider);
    // `stream()` only serves context compression. Deployment-catalog providers
    // (Azure, Volcengine Ark, Spark) address the request model by the card's
    // `config.deploymentName` — the same mapping `runAttemptWithRuntime`
    // applies from the run's frozen cards. The snapshot is authoritative once
    // it applies: a frozen card without a `deploymentName` freezes that
    // absence, so steps in the same run never disagree about the endpoint
    // (`readFrozenModelFacts` already merged the user alias into the card at
    // freeze time). Only a snapshot with no matching card resolves the
    // deployment catalog live, and an unresolvable one keeps the bare id.
    const frozenCard = state?.modelRuntimeConfig?.modelFacts?.cards.find(
      (card) =>
        card.providerId === payload.provider &&
        (card.id === payload.model || card.deploymentName === payload.model),
    );
    const deploymentName = !isProviderAcceptDeploymentName(payload.provider)
      ? undefined
      : frozenCard
        ? frozenCard.deploymentName
        : await this.resolveStreamDeploymentName(payload.provider, payload.model);
    const { provider: _provider, ...runtimePayload } = payload;
    // Compression shares the run's provider, so it must share the same wire protocol:
    // the browser resolved `apiMode` from the provider switch, a server run has to as well.
    const apiMode = await this.getResponseApiMode(payload.provider);

    return this.streamCompletion(
      runtime,
      {
        ...runtimePayload,
        ...(deploymentName && { deploymentName }),
        ...(apiMode && { apiMode }),
      },
      handlers,
      { model: payload.model, onDevice, provider: payload.provider, watched },
    );
  }

  /**
   * Context compression on top of a built `call_llm` context: the request is
   * assembled exactly like the run's attempts (same messages, tools, tool choice,
   * model parameters, output cap) with the summary instruction appended, so the
   * provider serves the unchanged prefix from its prompt cache.
   */
  async streamWithContext(
    input: LLMContextStreamInput,
    handlers?: LLMStreamHandlers,
  ): Promise<LLMStreamResult> {
    const { onDevice, runtime, watched } = await this.createStreamRuntime(input.provider);
    const chatPayload = await this.buildContextChatPayload({
      context: input.context,
      model: input.model,
      provider: input.provider,
      state: input.state,
    });

    return this.streamCompletion(
      runtime,
      {
        ...chatPayload,
        messages: [
          ...chatPayload.messages,
          ...input.appendMessages,
        ] as ChatStreamPayload['messages'],
        stream: true,
      },
      handlers,
      { model: input.model, onDevice, provider: input.provider, watched },
    );
  }

  /** Streams a compression request to completion and aggregates its text and usage. */
  private async streamCompletion(
    runtime: Pick<ModelRuntime, 'chat'>,
    payload: Record<string, unknown>,
    handlers: LLMStreamHandlers | undefined,
    {
      model,
      onDevice,
      provider,
      watched,
    }: {
      model: string;
      /** A device of the user runs the model. It has limits of its own, and nobody is told of them. */
      onDevice: boolean;
      provider: string;
      /** Whether to stop the provider when it goes silent (see `watchModelResponse`). */
      watched: boolean;
    },
  ): Promise<LLMStreamResult> {
    let content = '';
    let thinkingSize = 0;
    let usage: LLMStreamResult['usage'];
    let streamError: unknown;
    // A runtime can turn streaming off by itself; only the request it sent says so.
    const diagnostics: ModelRuntimeDiagnostics = {};

    const request = {
      isDocument: () => isDocumentRequest(payload, diagnostics),
      outputSize: () => content.length + thinkingSize,
    };
    const watch = watched ? watchModelResponse({ ...request, provider }) : undefined;
    // The run stands still for its summary as for any other answer.
    this.summaryCount += 1;
    const wait = onDevice
      ? undefined
      : reportModelWait({
          ...request,
          ctx: this.ctx,
          llmCallId: `${this.llmCallId(1)}:summary${this.summaryCount}`,
          model,
          provider,
        });
    const heard = () => watch?.heard();
    const options: ChatMethodOptions = {
      callback: {
        onCompletion: async (data: any) => {
          if (data.usage) usage = data.usage;
        },
        onError: async (errorData: unknown) => {
          streamError = errorData;
          handlers?.onError?.(errorData);
        },
        onText: async (text: string) => {
          content += text;
          if (text) wait?.wrote();
          handlers?.onText?.(text);
        },
        onThinking: async (thinking: string) => {
          thinkingSize += thinking.length;
          if (thinking) wait?.wrote();
        },
      },
      diagnostics,
      // `stream()` only serves context compression. Without a trigger, RouterRuntime
      // rejects the call in development (skipping compression) and bills it as
      // trigger=null in production.
      // A share-visitor run bills its share, like the run's own LLM calls;
      // any other run bills its root agent.
      metadata: {
        topicId: this.ctx.topicId,
        trigger: RequestTrigger.ContextCompression,
        ...(this.ctx.agentShareVisitor
          ? {
              ...shareSpendOrigin(this.ctx.agentShareVisitor),
              trigger: RequestTrigger.AgentShare,
            }
          : { billingAgentId: this.ctx.billingAgentId }),
      },
      onProviderEvent: heard,
      signal: watch?.signal,
      user: this.modelUserId,
    };

    try {
      await consumeStreamUntilDone(
        await chatUnderWatch(runtime, payload as any, options, watch),
        heard,
      );
    } catch (error) {
      throw watch?.error ?? error;
    } finally {
      watch?.dispose();
      await wait?.close();
    }
    // Some streams end cleanly on abort instead of throwing.
    if (watch?.error) throw watch.error;

    if (streamError) {
      throw new Error(getErrorMessage(streamError));
    }

    const result = { content, usage };
    handlers?.onFinish?.(result);
    return result;
  }

  /**
   * Lightweight calls (context compression) follow the same execution site as
   * the run's attempts; a relayed one gets its own call id outside the attempt
   * numbering.
   */
  private async createStreamRuntime(provider: string) {
    const state = (await this.ctx.loadAgentState?.(this.ctx.operationId)) ?? undefined;
    const site = await this.getExecutionSite(provider, state);

    if (site.site === 'unavailable') {
      throw createClientLlmExecutorUnavailableError(provider, site.reason);
    }
    if (site.site === 'client') {
      this.relayStreamCount += 1;
      return {
        runtime: this.createRelayRuntime(provider, site, {
          attempt: 1,
          callId: `${this.llmCallId(1)}:stream${this.relayStreamCount}`,
        }),
        onDevice: true,
        state,
        watched: false,
      };
    }

    return {
      onDevice: false,
      runtime: await this.createModelRuntime(provider),
      state,
      watched: isWatchedProvider(provider),
    };
  }

  /**
   * Live deployment-name resolution for a compression model outside the run's
   * frozen cards. Best effort: compression is an optimization, so an unknown
   * model keeps the bare id instead of failing the run.
   */
  private async resolveStreamDeploymentName(provider: string, model: string) {
    // The user's own model row first — a user-configured deployment alias
    // (`ai_models.config.deploymentName`) must win over the bundled card, and
    // a custom model has no bundled card at all. The deployment-owned catalog
    // behind `resolveServerModel` never sees this row, so without the read a
    // custom alias is replaced by the bundled alias or dropped, and the
    // request 404s on the user's endpoint.
    if (!this.ctx.agentShareVisitor?.visitorScope && this.ctx.serverDB && this.ctx.userId) {
      try {
        const row = await new AiModelModel(
          this.ctx.serverDB,
          this.ctx.userId,
          this.ctx.workspaceId,
        ).findByIdAndProvider(model, provider);
        const userAlias = (row?.config as AiModelConfig | null)?.deploymentName;
        if (userAlias) return userAlias;
      } catch (error) {
        // A user-row read failure must not kill the catalog fallback below,
        // but the fallback can yield a bundled alias (or fail) and 404
        // downstream, so the failed lookup must stay diagnosable.
        log(
          '[%s] deploymentName user-row lookup failed for %s:%s; falling back to the global catalog: %s',
          `${this.ctx.operationId}:${this.ctx.stepIndex}`,
          provider,
          model,
          getErrorMessage(error),
        );
      }
    }
    try {
      const resolved = await resolveServerModel(provider, model);
      return resolved.deploymentName;
    } catch (error) {
      log(
        '[%s] deploymentName catalog resolution failed for %s:%s; keeping the bare model id: %s',
        `${this.ctx.operationId}:${this.ctx.stepIndex}`,
        provider,
        model,
        getErrorMessage(error),
      );
      return undefined;
    }
  }

  /**
   * Live deployment-name resolution for a run attempt whose operation has no
   * frozen `modelFacts` snapshot (agent-signal memory actions, persisted
   * operations predating `modelFacts`). Same best-effort contract as
   * `resolveStreamDeploymentName`: an unresolvable model keeps the bare id.
   * The run's attempts share one resolution per provider:model (retries
   * included) instead of paying a catalog read per attempt.
   */
  private resolveAttemptDeploymentName(provider: string, model: string) {
    const key = `${provider}:${model}`;
    let promise = this.resolvedDeploymentNames.get(key);
    if (!promise) {
      promise = this.resolveStreamDeploymentName(provider, model).finally(() => {
        // Keep failures out of the cache so a transient catalog error doesn't
        // pin the bare id for the rest of the run.
        if (promise) {
          promise.then(
            (resolved) => {
              if (!resolved) this.resolvedDeploymentNames.delete(key);
            },
            () => this.resolvedDeploymentNames.delete(key),
          );
        }
      });
      this.resolvedDeploymentNames.set(key, promise);
    }
    return promise;
  }

  private createRelayRuntime(
    provider: string,
    site: Extract<LlmExecutionSite, { site: 'client' }>,
    call: { assistantMessageId?: string; attempt: number; callId: string },
  ) {
    const redis = getAgentRuntimeRedisClient();
    if (!redis) throw createClientLlmExecutorUnavailableError(provider, 'relay_unsupported');

    return new RelayModelRuntime({
      ...call,
      channelOperationId: site.channelOperationId,
      operationId: this.ctx.operationId,
      preferredClientId: site.preferredClientId,
      provider,
      redis,
      runtimeProvider: site.runtimeProvider,
      stepIndex: this.ctx.stepIndex,
      streamManager: this.ctx.streamManager,
      userId: this.ctx.userId!,
    });
  }

  private getExecutionSite(provider: string, state?: LLMAttemptInput['state']) {
    if (this.ctx.agentShareVisitor?.visitorScope)
      return Promise.resolve<LlmExecutionSite>({ site: 'server' });
    let promise = this.executionSitePromises.get(provider);
    if (!promise) {
      promise = resolveLlmExecutionSite({
        db: this.ctx.serverDB,
        provider,
        state,
        userId: this.ctx.userId!,
        workspaceId: this.ctx.workspaceId,
      });
      this.executionSitePromises.set(provider, promise);
    }
    return promise;
  }

  /**
   * When a relayed attempt fails for good — the executor vanished and the
   * re-dispatch budget is spent, or the total deadline passed — keep what the
   * device had already produced on the message, marked as cut short, rather
   * than dropping it with the error (U4b). Retried attempts start over, so
   * their partial output is discarded as usual — unless the last re-dispatch
   * produced nothing, in which case the latest earlier partial is kept.
   */
  private async keepRelayPartialOnTerminalError(
    input: LLMAttemptInput,
    execution: Extract<LLMAttemptExecution, { ok: false }>,
  ) {
    const { error } = execution;
    const messageId = input.assistantMessageId;
    if (!messageId) return;
    if (!isClientLlmRelayError(error) && !(error instanceof ModelOutputLimitError)) return;

    let output: Pick<LLMAttemptExecution['output'], 'content' | 'thinkingContent'> =
      execution.output;
    if (output.content || output.thinkingContent) {
      this.relayPartials.set(messageId, output);
    } else {
      const earlier = this.relayPartials.get(messageId);
      if (!earlier) return;
      output = earlier;
    }

    const classified = this.retryPolicy.classifyError(error);
    const budget = this.retryPolicy.resolveRetryBudget(input.provider, error);
    if (shouldRetryLLM(classified.kind, input.attempt, budget)) return;

    try {
      await this.ctx.messageModel.update(messageId, {
        content: output.content,
        metadata: { executionSite: 'client', interruptedMidStream: true } as any,
        ...(output.thinkingContent && { reasoning: { content: output.thinkingContent } }),
      });
    } catch (error) {
      console.error('[ServerLLMTransport] Failed to keep relayed partial output:', error);
    }
  }

  private loadProviderConfig(provider: string): Promise<ProviderConfigSnapshot | undefined> {
    // A visitor-funded call uses only the deployment's provider. Neither party's keys may enter it.
    if (this.ctx.agentShareVisitor?.visitorScope) return Promise.resolve(undefined);
    let promise = this.providerConfigPromises.get(provider);
    if (!promise) {
      promise = new AiProviderModel(this.ctx.serverDB, this.ctx.userId!, this.ctx.workspaceId)
        .getAiProviderById(provider, async (encryptedKeyVaults) => encryptedKeyVaults)
        .then((providerConfig) =>
          providerConfig
            ? {
                config: providerConfig.config,
                keyVaults:
                  typeof providerConfig.keyVaults === 'string' ? providerConfig.keyVaults : null,
                settings: providerConfig.settings,
              }
            : undefined,
        );
      this.providerConfigPromises.set(provider, promise);
      // A retry reads the row again instead of repeating a failed read.
      promise.catch(() => this.providerConfigPromises.delete(provider));
    }
    return promise;
  }

  private get modelUserId() {
    const visitor = this.ctx.agentShareVisitor;
    return visitor?.visitorScope ? visitor.visitorUserId : this.ctx.userId!;
  }

  private createModelRuntime(provider: string) {
    const scope = this.ctx.agentShareVisitor?.visitorScope;
    if (scope && scope.provider !== provider) throw new Error('Unsupported share provider');
    return initModelRuntimeFromDB(
      this.ctx.serverDB,
      this.modelUserId,
      provider,
      scope ? (scope.workspaceId ?? undefined) : this.ctx.workspaceId,
      () => this.loadProviderConfig(provider),
    );
  }

  private async loadResponseApiMode(provider: string) {
    return resolveProviderResponseApiMode(
      this.ctx.serverDB,
      this.ctx.userId!,
      provider,
      this.ctx.workspaceId,
      () => this.loadProviderConfig(provider),
    );
  }

  private getResponseApiMode(provider: string) {
    let promise = this.responseApiModePromises.get(provider);
    if (!promise) {
      promise = this.loadResponseApiMode(provider);
      this.responseApiModePromises.set(provider, promise);
    }
    return promise;
  }

  private getModelRuntime(provider: string) {
    let promise = this.modelRuntimePromises.get(provider);
    if (!promise) {
      promise = this.createModelRuntime(provider);
      this.modelRuntimePromises.set(provider, promise);
    }
    return promise;
  }

  /**
   * The provider request for a built context, shared by the run's attempts and
   * warm-prefix compression so both send byte-identical prefixes. `stream` is
   * left to the caller.
   */
  private async buildContextChatPayload(
    input: Pick<LLMAttemptInput, 'context' | 'model' | 'provider' | 'state'>,
  ) {
    const tools = input.context.resolvedTools?.tools.length
      ? input.context.resolvedTools.tools
      : undefined;
    // Providers that address models by a deployment/catalog name (Azure,
    // Volcengine Ark, Spark) resolve the request model from the card's
    // `config.deploymentName`. The run froze the matching card at operation
    // creation, so the mapping needs no bank or DB read per attempt. The
    // snapshot is authoritative once it applies: a frozen card without a
    // `deploymentName` freezes that absence, so attempts in the same run
    // never disagree about the endpoint. Live resolution serves only
    // operations whose snapshot has no matching card (agent-signal memory
    // actions, persisted operations predating `modelFacts`) — the same
    // mapping `stream()` applies for compression models. Frozen and live
    // aliases sit behind the same provider gate: adapters that don't consume
    // the field (OpenAI-compatible factories forward unknown payload fields)
    // must never see the internal mapping on the wire.
    const frozenCard = input.state.modelRuntimeConfig?.modelFacts?.cards.find(
      (card) =>
        card.providerId === input.provider &&
        (card.id === input.model || card.deploymentName === input.model),
    );
    const deploymentName = !isProviderAcceptDeploymentName(input.provider)
      ? undefined
      : frozenCard
        ? frozenCard.deploymentName
        : await this.resolveAttemptDeploymentName(input.provider, input.model);
    const apiMode = await this.getResponseApiMode(input.provider);
    const modelParameters = input.context.modelParameters as Partial<ChatStreamPayload> | undefined;
    const stepMaxTokens = resolveStepMaxTokens({
      cards: input.state.modelRuntimeConfig?.modelFacts?.cards,
      model: input.model,
      provider: input.provider,
      reasoningEffort: modelParameters?.reasoning_effort,
      requested: modelParameters?.max_tokens,
    });
    return {
      messages: input.context.messages as ChatStreamPayload['messages'],
      model: input.model,
      tools,
      ...(tools && input.state.toolChoice && { tool_choice: input.state.toolChoice }),
      ...(apiMode && { apiMode }),
      ...modelParameters,
      // After the agent's parameters: they carry `max_tokens: undefined` when
      // the user has not enabled a limit.
      ...(stepMaxTokens && { max_tokens: stepMaxTokens }),
      ...(typeof input.context.preserveThinking === 'boolean' && {
        preserveThinking: input.context.preserveThinking,
      }),
      ...(deploymentName && { deploymentName }),
    };
  }

  private async runAttemptWithRuntime(
    input: LLMAttemptInput,
    modelRuntime: Pick<ModelRuntime, 'chat' | 'handleChatStreamError'>,
    ctx: RuntimeExecutorContext = this.ctx,
    options: {
      enforceInvocationDeadline?: boolean;
      llmCallId?: string;
      watchResponse?: boolean;
    } = {},
  ): Promise<LLMAttemptExecution> {
    const resolved = input.context.resolvedTools;
    if (!resolved) throw new Error('Resolved tools are required for a server LLM attempt');

    const chatPayload = {
      ...(await this.buildContextChatPayload(input)),
      stream: resolveRequestStream(this.ctx, input.context),
    };
    const operationLogId = `${this.ctx.operationId}:${this.ctx.stepIndex}`;
    const visitor = ctx.agentShareVisitor ?? input.state.principal?.actor?.shareVisitor;
    const attempt = createServerCallLlmAttempt({
      attempt: input.attempt,
      ...(visitor ? shareSpendOrigin(visitor) : { billingAgentId: ctx.billingAgentId }),
      blobStore: this.blobStore,
      chatPayload,
      getToolActivationContext: input.context.getToolActivationContext,
      ctx,
      // Relayed attempts size their own deadlines to the invocation
      // (`fitLlmRelayDeadlines`) and keep their partials themselves.
      enforceInvocationDeadline: options.enforceInvocationDeadline,
      events: input.events,
      executionModel: input.context.executionModel,
      llmCallId: options.llmCallId,
      maxAttempts: input.maxAttempts,
      messageCount: chatPayload.messages.length,
      model: input.model,
      modelRuntime,
      onFirstChunk: input.onFirstChunk ?? (() => {}),
      operationLogId,
      provider: input.provider,
      resolved,
      // Carry the originating request's client IP / user agent from the run's
      // state.metadata into the attempt so the LLM-call metadata can surface them
      // for auditing and spend attribution.
      clientIp: input.state.principal?.audit?.clientIp,
      topicId: input.state.origin?.topicId,
      trigger: input.state.origin?.trigger,
      userAgent: input.state.principal?.audit?.userAgent,
      watchResponse: options.watchResponse,
    });

    try {
      await attempt.execute();
      return { ok: true, output: attempt.snapshot() };
    } catch (error) {
      attempt.clearBuffers();
      const output = attempt.snapshot();
      this.retryPolicy.recordStreamInterruptionRetryability(error, output);
      return { error, ok: false, output };
    }
  }
}
