import type { AgentEvent, BlobStore, LLMAttemptOutput } from '@lobechat/agent-runtime';
import { ToolNameResolver } from '@lobechat/context-engine';
import type {
  Base64ImageData,
  ChatMethodOptions,
  ChatStreamPayload,
  ContentPartData,
  ModelRuntime,
  ModelRuntimeDiagnostics,
  OnFinishData,
} from '@lobechat/model-runtime';
import {
  cacheTTLToSeconds,
  consumeStreamUntilDone,
  isEmptyModelCompletion,
  isModelRefusalFinishReason,
  isOutputLimitReachedWithoutAnswer,
  ModelEmptyError,
  ModelOutputLimitError,
  ModelRefusalError,
  resolveImplicitCacheTTLSeconds,
} from '@lobechat/model-runtime';
import { createStreamExecutionError as createStreamExecutionErrorBase } from '@lobechat/model-runtime/errors';
import type {
  ChatImageItem,
  ChatToolPayload,
  GroundingSearch,
  MessagePromptCache,
  MessageToolCall,
  ModelPerformance,
  ModelReasoning,
  ModelUsage,
  SpendOrigin,
} from '@lobechat/types';
import { AgentRuntimeErrorType } from '@lobechat/types';

import type { ModelCompletionFailureReason } from '@/business/server/recordModelCompletionFailure';
import { recordModelCompletionFailure } from '@/business/server/recordModelCompletionFailure';
import {
  createInvocationDeadlineSignal,
  type InvocationDeadlineSignal,
  isInvocationDeadlineAbort,
} from '@/server/utils/invocationDeadline';

import type { RuntimeExecutorContext } from '../context';
import { isOperationInterrupted, log, timing } from '../executorHelpers';
import {
  chatUnderWatch,
  isDocumentRequest,
  type ModelResponseWatch,
  watchModelResponse,
} from './modelResponseWatch';
import { type ModelWaitReport, reportModelWait } from './modelWaitReporter';
import {
  createServerCallLlmStreamSink,
  type ServerCallLlmStreamSink,
} from './serverCallLlmStreamSink';
import type { ServerCallLlmTooling } from './serverCallLlmTooling';

/**
 * Room left before the step invocation is killed for stopping the stream,
 * persisting the partial message, recording the failure and settling the
 * operation. Twice the device relay's `LLM_RELAY_INVOCATION_MARGIN_MS`: the
 * wrap-up time is not measured, and a kill during it loses that wrap-up, while
 * the extra 30s costs the call about 2% of a late-started step's window.
 *
 * The cut-off call is not billed to the user: the provider reports output
 * tokens only when the stream ends, and the visible reasoning is a summary of
 * the billed thinking, so no estimate from the partial text is accurate. The
 * upstream may still bill it; stopping redeliveries is what bounds that cost.
 */
export const LLM_STEP_DEADLINE_MARGIN_MS = 60_000;

/** Shortest window an LLM call gets, however late in the invocation it starts. */
const LLM_STEP_DEADLINE_MIN_MS = 15_000;

/**
 * The step invocation was about to be killed while the model was still
 * streaming. Typed so the retry policy stops instead of regenerating the same
 * long output, and so the UI renders a dedicated message.
 */
export const createLlmStepTimeoutError = (provider: string) =>
  Object.assign(new Error('LLM call stopped before the step invocation deadline'), {
    errorType: AgentRuntimeErrorType.LlmStepTimeout,
    provider,
  });

export const isLlmStepTimeoutError = (error: unknown): boolean =>
  (error as { errorType?: unknown } | null)?.errorType === AgentRuntimeErrorType.LlmStepTimeout;

interface CreateServerCallLlmAttemptInput extends Omit<SpendOrigin, 'trigger'> {
  attempt: number;
  blobStore?: BlobStore;
  chatPayload: ChatStreamPayload;
  /** Client IP of the originating request, forwarded into the LLM-call metadata for auditing and spend attribution. */
  clientIp?: string;
  ctx: RuntimeExecutorContext;
  /**
   * Stop the call shortly before the step invocation is killed (see
   * `createInvocationDeadlineSignal`). Off for relayed attempts, which manage
   * their own deadline.
   */
  enforceInvocationDeadline?: boolean;
  events: AgentEvent[];
  /** Concrete target model id when the request uses an alias or virtual model. */
  executionModel?: string;
  getToolActivationContext?: ChatMethodOptions['getToolActivationContext'];
  /**
   * Names this request to the clients of the run, which are told when its model keeps them
   * waiting. Absent for a model on a device: nobody is told about that.
   */
  llmCallId?: string;
  maxAttempts: number;
  messageCount: number;
  model: string;
  modelRuntime: Pick<ModelRuntime, 'chat' | 'handleChatStreamError'>;
  onFirstChunk: () => void;
  operationLogId: string;
  provider: string;
  resolved: ServerCallLlmTooling['resolved'];
  topicId?: string;
  trigger?: unknown;
  /** User agent of the originating request, forwarded into the LLM-call metadata for auditing and spend attribution. */
  userAgent?: string;
  /**
   * Stop the call when its provider stops answering (see `watchModelResponse`).
   * Off for relayed attempts and for the platform's own provider: both wait for
   * more than one channel, with limits of their own.
   */
  watchResponse?: boolean;
}

/** Wrap a stream `error` event payload into a throwable Error that keeps its code. */
export const createStreamExecutionError = (errorData: unknown) =>
  createStreamExecutionErrorBase(errorData, { messagePrefix: 'LLM stream error: ' });

export class ServerCallLlmAttempt {
  private answerSalvagedFromReasoning = false;
  private readonly attempt: number;
  private readonly base64ImageEvents: Base64ImageData[] = [];
  private readonly chatPayload: ChatStreamPayload;
  private completion?: OnFinishData;
  private readonly contentPartEvents: ContentPartData[] = [];
  private readonly ctx: RuntimeExecutorContext;
  private readonly executionModel?: string;
  private readonly getToolActivationContext?: ChatMethodOptions['getToolActivationContext'];
  private finishReason?: string;
  private grounding: GroundingSearch | null = null;
  private readonly imageList: ChatImageItem[] = [];
  private readonly llmCallId?: string;
  private readonly maxAttempts: number;
  private readonly messageCount: number;
  private readonly model: string;
  private readonly modelRuntime: Pick<ModelRuntime, 'chat' | 'handleChatStreamError'>;
  private readonly onFirstChunk: () => void;
  private readonly operationLogId: string;
  private readonly provider: string;
  private promptCache?: MessagePromptCache;
  private promptCacheEstimate?: LLMAttemptOutput['promptCacheEstimate'];
  private reasoning?: ModelReasoning;
  private readonly reasoningPartEvents: ContentPartData[] = [];
  private readonly resolved: ServerCallLlmTooling['resolved'];
  private readonly runtimeDiagnostics: ModelRuntimeDiagnostics = {};
  private readonly runtimeMetadata: Record<string, unknown>;
  private speed?: ModelPerformance;
  private readonly streamSink: ServerCallLlmStreamSink;
  private streamError?: unknown;
  private toolCalls: MessageToolCall[] = [];
  private toolsCalling: ChatToolPayload[] = [];
  private readonly topicId?: string;
  private readonly trigger?: unknown;
  private usage?: ModelUsage;
  private deadline?: InvocationDeadlineSignal;
  private readonly enforceInvocationDeadline: boolean;
  private wait?: ModelWaitReport;
  private watch?: ModelResponseWatch;
  private readonly watchResponse: boolean;

  constructor({
    agentShare,
    visitorShare,
    attempt,
    billingAgentId,
    blobStore,
    chatPayload,
    getToolActivationContext,
    clientIp,
    ctx,
    enforceInvocationDeadline,
    events,
    executionModel,
    llmCallId,
    maxAttempts,
    messageCount,
    model,
    modelRuntime,
    onFirstChunk,
    operationLogId,
    provider,
    resolved,
    topicId,
    trigger,
    userAgent,
    watchResponse,
  }: CreateServerCallLlmAttemptInput) {
    this.attempt = attempt;
    this.chatPayload = chatPayload;
    this.getToolActivationContext = getToolActivationContext;
    this.ctx = ctx;
    this.enforceInvocationDeadline = !!enforceInvocationDeadline;
    this.watchResponse = !!watchResponse;
    this.executionModel = executionModel;
    this.llmCallId = llmCallId;
    this.maxAttempts = maxAttempts;
    this.messageCount = messageCount;
    this.model = model;
    this.modelRuntime = modelRuntime;
    this.onFirstChunk = onFirstChunk;
    this.operationLogId = operationLogId;
    this.provider = provider;
    this.resolved = resolved;
    this.runtimeMetadata = {
      agentShare,
      visitorShare,
      billingAgentId,
      clientIp,
      operationId: ctx.operationId,
      topicId,
      trigger,
      userAgent,
    };
    this.streamSink = createServerCallLlmStreamSink({
      blobStore,
      ctx,
      events,
      operationLogId,
    });
    this.topicId = topicId;
    this.trigger = trigger;
  }

  async execute(): Promise<void> {
    // Without this the host kills the invocation mid-stream: the route attempt
    // never finalizes, nothing is billed while the upstream bills the full
    // output, and the queue redelivers the step to regenerate it from scratch.
    this.deadline = this.enforceInvocationDeadline
      ? createInvocationDeadlineSignal({
          marginMs: LLM_STEP_DEADLINE_MARGIN_MS,
          minMs: LLM_STEP_DEADLINE_MIN_MS,
        })
      : undefined;
    const request = {
      isDocument: () => isDocumentRequest(this.chatPayload, this.runtimeDiagnostics),
      outputSize: () => this.getOutputSize(),
    };
    this.watch = this.watchResponse
      ? watchModelResponse({
          ...request,
          provider: this.provider,
          stopped: this.resolveSignal(),
        })
      : undefined;
    this.wait = this.llmCallId
      ? reportModelWait({
          ...request,
          ctx: this.ctx,
          llmCallId: this.llmCallId,
          model: this.model,
          provider: this.provider,
        })
      : undefined;
    try {
      await this.executeModelCall();

      // A fallback route can finish without cache timing. Preserve this request's
      // write estimate for replay without claiming a cache entry exists.
      if (
        !this.promptCache &&
        this.finishReason !== 'abort' &&
        !this.ctx.abortSignal?.aborted &&
        this.chatPayload.enabledContextCaching !== false &&
        (this.provider === 'anthropic' || this.provider === 'bedrock')
      ) {
        this.promptCacheEstimate = this.chatPayload.contextCachingTTL === '1h' ? '1h' : '5m';
      }
    } catch (error) {
      await this.wait?.close();
      const timeout = this.watch?.error;
      if (timeout) {
        log('[%s] LLM call stopped: %O', this.operationLogId, timeout.error);
        await this.recordCompletionFailure(
          timeout.error.stage === 'first_chunk' ? 'provider_error' : 'stream_error',
          timeout,
        );
        throw timeout;
      }

      if (isInvocationDeadlineAbort(this.deadline?.signal)) {
        log(
          '[%s] LLM call stopped before the invocation deadline (content: %d chars, reasoning: %d chars)',
          this.operationLogId,
          this.streamSink.content.length,
          this.streamSink.thinkingContent.length,
        );
        await this.recordCompletionFailure('stream_error', error);
        throw createLlmStepTimeoutError(this.provider);
      }

      const isAlreadyRecorded =
        error instanceof ModelEmptyError || error instanceof ModelRefusalError;
      const isAborted = this.runtimeDiagnostics.providerResponse?.aborted;
      if (!isAlreadyRecorded && !isAborted && !(await isOperationInterrupted(this.ctx))) {
        const receivedProviderOutput =
          this.streamError !== undefined ||
          this.runtimeDiagnostics.providerResponse?.firstEventAt !== undefined;
        await this.recordCompletionFailure(
          receivedProviderOutput ? 'stream_error' : 'provider_error',
          error,
        );
      }

      throw error;
    } finally {
      this.watch?.dispose();
      this.deadline?.dispose();
    }
  }

  private async executeModelCall(): Promise<void> {
    log(
      '[%s][call_llm] calling model-runtime chat (attempt %d/%d, model: %s, messages: %d, tools: %d)',
      this.operationLogId,
      this.attempt,
      this.maxAttempts,
      this.model,
      this.messageCount,
      this.chatPayload.tools?.length ?? 0,
    );

    const requestStartedAt = Date.now();
    const chatOptions: ChatMethodOptions = {
      callback: {
        onBase64Image: async ({ image }) => {
          this.onFirstChunk();
          this.base64ImageEvents.push({ ...image });
          await this.streamSink.appendBase64Image(image);
          this.wait?.wrote();
        },
        onCompletion: async (data) => {
          this.completion = data;
          if (data.usage) this.usage = data.usage;
          // Providers that cache on their own (OpenAI, Kimi, ...) state no lifetime; use the
          // family's known one, but only once the reply shows the channel actually caches.
          const ttlSeconds =
            cacheTTLToSeconds(data.pricingOptions?.lookupParams?.ttl) ??
            (data.usage?.inputCachedTokens
              ? resolveImplicitCacheTTLSeconds(this.executionModel ?? this.model)
              : undefined);
          this.promptCache = ttlSeconds
            ? {
                ...(this.chatPayload.contextCachingTTL === '1h' && { explicitOneHour: true }),
                requestStartedAt,
                ttlSeconds,
              }
            : undefined;
          if (data.speed) this.speed = data.speed;
          if (data.finishReason) this.finishReason = data.finishReason;
          if (data.reasoning) this.reasoning = data.reasoning;
        },
        onContentPart: async (part) => {
          this.onFirstChunk();
          this.contentPartEvents.push({ ...part });
          await this.streamSink.appendContentPart(part);
          if (part.content) this.wait?.wrote();
        },
        onError: async (errorData) => {
          this.streamError = errorData;
          console.error(`[${this.operationLogId}][stream_error]`, errorData);
        },
        onGrounding: async (groundingData) => {
          log(`[${this.operationLogId}][grounding] %O`, groundingData);
          this.grounding = groundingData;

          await this.ctx.streamManager.publishStreamChunk(
            this.ctx.operationId,
            this.ctx.stepIndex,
            {
              chunkType: 'grounding',
              grounding: groundingData,
            },
          );
        },
        onReasoningPart: async (part) => {
          this.onFirstChunk();
          this.reasoningPartEvents.push({ ...part });
          await this.streamSink.appendReasoningPart(part);
          if (part.content) this.wait?.wrote();
        },
        onText: async (text) => {
          this.onFirstChunk();
          timing(
            '[%s] onText received chunk at %d, length: %d',
            this.operationLogId,
            Date.now(),
            text.length,
          );
          await this.streamSink.appendText(text);
          if (text) this.wait?.wrote();
        },
        onThinking: async (reasoning) => {
          this.onFirstChunk();
          timing(
            '[%s] onThinking received chunk at %d, length: %d',
            this.operationLogId,
            Date.now(),
            reasoning.length,
          );
          await this.streamSink.appendThinking(reasoning);
          if (reasoning) this.wait?.wrote();
        },
        onToolsCalling: async ({ toolsCalling: raw }) => {
          const resolvedCalls = new ToolNameResolver().resolve(
            raw,
            this.resolved.promptManifestMap,
            this.resolved.tools.map((tool) => tool.function.name),
          );
          const payload = resolvedCalls.map((toolCall) => ({
            ...toolCall,
            executor: this.resolved.executorMap?.[toolCall.identifier],
            source: this.resolved.sourceMap[toolCall.identifier],
          }));

          this.toolsCalling = payload;
          // Keep raw arguments through execution so malformed JSON can reach the
          // tool error path and give the model a self-repair signal. Finalizers
          // sanitize only the persisted DB and replay-state copies.
          this.toolCalls = raw;
          if (raw.length > 0) this.wait?.wrote();

          await this.streamSink.flushTextBuffer();
          // Throttled, not published per delta: providers stream tool arguments
          // token by token and each callback carries the full accumulated call
          // list, so publishing every one floods Redis and the Gateway with
          // ever-growing duplicate payloads. The sink coalesces them and always
          // ships the final snapshot.
          this.streamSink.queueToolsCalling(payload);
        },
      },
      diagnostics: this.runtimeDiagnostics,
      getToolActivationContext: this.getToolActivationContext,
      metadata: this.runtimeMetadata,
      onProviderEvent: this.heard,
      signal: this.resolveSignal(),
      user: this.ctx.agentShareVisitor?.visitorScope
        ? this.ctx.agentShareVisitor.visitorUserId
        : this.ctx.userId,
    };
    const response = await chatUnderWatch(
      this.modelRuntime,
      this.chatPayload,
      chatOptions,
      this.watch,
    );

    try {
      await consumeStreamUntilDone(response, this.heard);

      if (this.streamError) throw createStreamExecutionError(this.streamError);
    } catch (error) {
      await this.reportStreamFailure(error, chatOptions);
      throw error;
    }
    // Some streams end cleanly on abort instead of throwing; a cut-off answer
    // or half-streamed tool call must not pass as a completed turn.
    if (isInvocationDeadlineAbort(this.deadline?.signal)) throw this.deadline!.signal.reason;
    if (this.watch?.error) throw this.watch.error;
    // The provider is done. What follows is our own work.
    this.watch?.dispose();
    await this.wait?.close();

    await this.streamSink.flushTextBuffer();
    await this.streamSink.flushReasoningBuffer();
    // Ships the final tool-call snapshot before the step's tool lifecycle events
    // go out, so the client has the complete `tools` array by the time the first
    // `tool_start` addresses it.
    await this.streamSink.flushToolsCallingBuffer();
    this.streamSink.clearBuffers();
    await this.streamSink.waitForImageUploads();

    await this.assertNonEmptyCompletion();
    this.salvageAnswerFromReasoning();
    this.logResult();
  }

  private readonly heard = () => this.watch?.heard();

  private getOutputSize() {
    const { content, hasContentImages, hasReasoningImages, thinkingContent } = this.streamSink;
    if (hasContentImages || hasReasoningImages || this.base64ImageEvents.length > 0)
      return Infinity;
    return this.toolCalls.reduce(
      (size, call) => size + (call.function?.arguments?.length ?? 0),
      content.length + thinkingContent.length,
    );
  }

  /**
   * The user-stop signal, the invocation deadline when the host declared one, and
   * the watch on the provider.
   */
  private resolveSignal(): AbortSignal | undefined {
    const signals = [this.ctx.abortSignal, this.deadline?.signal, this.watch?.signal].filter(
      (signal): signal is AbortSignal => !!signal,
    );
    return signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  }

  clearBuffers() {
    this.streamSink.clearBuffers();
  }

  snapshot(): LLMAttemptOutput {
    return {
      answerSalvagedFromReasoning: this.answerSalvagedFromReasoning,
      content: this.streamSink.content,
      contentParts: [...this.streamSink.contentParts],
      finishReason: this.finishReason,
      grounding: this.grounding,
      hasContentImages: this.streamSink.hasContentImages,
      hasReasoningImages: this.streamSink.hasReasoningImages,
      imageList: [...this.imageList],
      promptCache: this.promptCache,
      ...(this.promptCacheEstimate && { promptCacheEstimate: this.promptCacheEstimate }),
      reasoning: this.reasoning,
      reasoningParts: [...this.streamSink.reasoningParts],
      speed: this.speed,
      thinkingContent: this.streamSink.thinkingContent,
      toolCalls: [...this.toolCalls],
      toolsCalling: [...this.toolsCalling],
      usage: this.usage,
    };
  }

  /**
   * `chat()` has already returned here, so its `onChatError` hook never sees these failures —
   * including routed fallbacks that all fail mid-stream. Report them so they get the same
   * sanitizing and error logging, and a trace id for the error card.
   */
  private async reportStreamFailure(error: unknown, options: ChatMethodOptions) {
    // Empty completions and refusals carry their own classification and UI.
    if (error instanceof ModelEmptyError || error instanceof ModelRefusalError) return;
    if (this.runtimeDiagnostics.providerResponse?.aborted) return;
    // Our own stop, settled by `execute()`; not a provider failure to report.
    if (isInvocationDeadlineAbort(this.deadline?.signal) || this.watch?.error) return;
    if (await isOperationInterrupted(this.ctx)) return;

    await this.modelRuntime.handleChatStreamError(error, { options, payload: this.chatPayload });
  }

  private async assertNonEmptyCompletion() {
    const imageCount = this.getOutputImageCount();
    const toolCallCount = this.toolsCalling.length + this.toolCalls.length;
    const isRefusal = isModelRefusalFinishReason(this.finishReason);
    /**
     * A refusal needs ordinary response output to count as a successful
     * completion. Provider-internal reasoning alone must not turn a blank
     * refusal into a successful assistant message.
     */
    const visibleReasoning = isRefusal ? '' : this.streamSink.thinkingContent;
    const isEmpty = isEmptyModelCompletion({
      content: this.streamSink.content,
      hasGrounding: !!this.grounding,
      imageCount,
      outputTokens: this.usage?.totalOutputTokens,
      reasoning: visibleReasoning,
      toolCallCount,
    });
    // Also holds when the thinking was shown: without an answer the turn must
    // not end as a silent success.
    const isOutputLimitReached = isOutputLimitReachedWithoutAnswer({
      content: this.streamSink.content,
      finishReason: this.finishReason,
      imageCount,
      toolCallCount,
    });

    if ((!isEmpty && !isOutputLimitReached) || (await isOperationInterrupted(this.ctx))) return;

    const diagnostics = {
      attempt: this.attempt,
      contentLength: this.streamSink.content.length,
      cost: this.usage?.cost,
      finishReason: this.finishReason,
      imageCount,
      maxAttempts: this.maxAttempts,
      model: this.model,
      outputTokens: this.usage?.totalOutputTokens,
      provider: this.provider,
      reasoningLength: this.streamSink.thinkingContent.length,
      toolCallCount,
    };

    await this.recordCompletionFailure(isRefusal ? 'refusal' : 'empty_completion');

    if (isRefusal) {
      log(
        '[%s] Model explicitly refused an empty completion (attempt %d/%d) — throwing terminal ModelRefusalError',
        this.operationLogId,
        this.attempt,
        this.maxAttempts,
      );
      throw new ModelRefusalError(undefined, diagnostics);
    }

    if (isOutputLimitReached) {
      log(
        '[%s] Output limit reached before any answer (attempt %d/%d, output tokens: %d) — throwing terminal ModelOutputLimitError',
        this.operationLogId,
        this.attempt,
        this.maxAttempts,
        this.usage?.totalOutputTokens,
      );
      throw new ModelOutputLimitError(undefined, diagnostics);
    }

    log(
      '[%s] Model returned an empty completion (attempt %d/%d) — throwing terminal ModelEmptyError',
      this.operationLogId,
      this.attempt,
      this.maxAttempts,
    );
    throw new ModelEmptyError(undefined, diagnostics);
  }

  /**
   * Native multimodal responses store generated images in contentParts rather
   * than the legacy imageList. Count both paths so image-only completions are
   * not mistaken for empty provider responses.
   */
  private getOutputImageCount() {
    const contentPartImageCount = this.streamSink.contentParts.filter(
      (part) => part.type === 'image',
    ).length;

    return this.imageList.length + contentPartImageCount;
  }

  private async recordCompletionFailure(reason: ModelCompletionFailureReason, error?: unknown) {
    try {
      const providerEvidence =
        this.runtimeDiagnostics.providerRequest || this.runtimeDiagnostics.providerResponse
          ? this.runtimeDiagnostics
          : undefined;
      const routeEvidence = this.runtimeMetadata.routeAttempt;
      const runtimeEvidence =
        providerEvidence === undefined && routeEvidence === undefined
          ? undefined
          : { provider: providerEvidence, route: routeEvidence };

      await recordModelCompletionFailure({
        attempt: this.attempt,
        maxAttempts: this.maxAttempts,
        model: this.model,
        operationId: this.ctx.operationId,
        operationLogId: this.operationLogId,
        provider: this.provider,
        reason,
        request: this.chatPayload,
        response: {
          base64ImageEvents: [...this.base64ImageEvents],
          completion: this.completion,
          contentPartEvents: [...this.contentPartEvents],
          ...(error === undefined
            ? {}
            : {
                error:
                  error instanceof Error
                    ? { message: error.message.slice(0, 500), name: error.name }
                    : { message: String(error).slice(0, 500) },
              }),
          output: this.snapshot(),
          reasoningPartEvents: [...this.reasoningPartEvents],
          ...(this.streamError === undefined ? {} : { streamError: this.streamError }),
        },
        ...(runtimeEvidence ? { runtime: runtimeEvidence } : {}),
        stepIndex: this.ctx.stepIndex,
        topicId: this.topicId,
        trigger: this.trigger,
        userId: this.ctx.userId,
        workspaceId: this.ctx.workspaceId,
      });
    } catch (error) {
      console.error('[ModelCompletionFailure] Failed to record completion evidence.', {
        error: error instanceof Error ? error.message : String(error),
        operationId: this.ctx.operationId,
        stepIndex: this.ctx.stepIndex,
      });
    }
  }

  private logResult() {
    log(
      '[%s] finish model-runtime calling | content: %d chars | reasoning: %d chars | tools: %d | usage: %s',
      this.operationLogId,
      this.streamSink.content.length,
      this.streamSink.thinkingContent.length,
      this.toolsCalling.length,
      this.usage ? 'yes' : 'none',
    );

    if (this.streamSink.thinkingContent) {
      log(`[${this.operationLogId}][reasoning]`, this.streamSink.thinkingContent);
    }
    if (this.streamSink.content) {
      log(`[${this.operationLogId}][content]`, this.streamSink.content);
    }
    if (this.toolsCalling.length > 0) {
      log(`[${this.operationLogId}][toolsCalling] `, this.toolsCalling);
    }
    if (this.usage) {
      log(`[${this.operationLogId}][usage] %O`, this.usage);
    }
  }

  private salvageAnswerFromReasoning() {
    const isTerminalNaturalStop = this.finishReason === 'end_turn' || this.finishReason === 'stop';
    if (
      isTerminalNaturalStop &&
      this.toolsCalling.length === 0 &&
      this.toolCalls.length === 0 &&
      this.streamSink.content.trim().length === 0 &&
      this.streamSink.thinkingContent.trim().length > 0 &&
      !this.streamSink.hasReasoningImages
    ) {
      log(
        '[%s] answer-in-thinking salvage: promoting %d chars of reasoning to content',
        this.operationLogId,
        this.streamSink.thinkingContent.length,
      );
      this.streamSink.content = this.streamSink.thinkingContent;
      this.streamSink.thinkingContent = '';
      this.answerSalvagedFromReasoning = true;
    }
  }
}

export const createServerCallLlmAttempt = (input: CreateServerCallLlmAttemptInput) =>
  new ServerCallLlmAttempt(input);
