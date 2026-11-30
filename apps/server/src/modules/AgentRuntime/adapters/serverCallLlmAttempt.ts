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
  ModelEmptyError,
  ModelRefusalError,
  resolveImplicitCacheTTLSeconds,
} from '@lobechat/model-runtime';
import type {
  AgentShareVisitorIds,
  ChatImageItem,
  ChatToolPayload,
  GroundingSearch,
  MessagePromptCache,
  MessageToolCall,
  ModelPerformance,
  ModelReasoning,
  ModelUsage,
} from '@lobechat/types';
import { AgentRuntimeErrorType, ChatErrorType } from '@lobechat/types';
import { pickString, toRecord } from '@lobechat/utils/object';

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

interface CreateServerCallLlmAttemptInput {
  /**
   * Shared-agent attribution for a visitor run. The call is billed to the
   * share's CREATOR, so without this the spend row is indistinguishable from
   * the creator's own usage. Only ids — never the share's tool/memory grants;
   * the caller projects with `toAgentShareVisitorIds`.
   */
  agentShareVisitorIds?: AgentShareVisitorIds;
  attempt: number;
  /** See `RuntimeExecutorContext.billingAgentId`. */
  billingAgentId?: string;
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
  getToolActivationContext?: ChatMethodOptions['getToolActivationContext'];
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
}

/**
 * Codes a stream `error` payload may legitimately carry in its `type` field.
 *
 * Stream error data is untyped: providers pass their own vocabulary through
 * (`api_error`, `invalid_request_error`, the bare string `error`, …), so `type`
 * is only promoted to a classification when it names a code we actually own.
 */
const KNOWN_ERROR_CODES = new Set<string>([
  ...Object.values(AgentRuntimeErrorType),
  ...Object.values(ChatErrorType).map(String),
]);

/**
 * Wrap a stream `error` event payload into a throwable Error.
 *
 * Stream sources emit two shapes. A flat one carries `message` at the top
 * level; the classified one — what provider stream transformers produce for
 * terminal policy rejections — nests the human text under `body` and puts the
 * code in `type`:
 *
 * ```ts
 * { body: { context: {…}, message: 'The content was blocked (SAFETY)…' }, type: 'ProviderContentPolicyViolation' }
 * ```
 *
 * Both halves of that shape used to be dropped. `message` was read only from
 * the top level, so the entire payload was `JSON.stringify`-ed into the text,
 * and the code was copied onto the Error as `type` — which `formatErrorForState`
 * does not read (it keys off `errorType`, and its `type`-only path deliberately
 * excludes Error instances). A classified provider rejection therefore landed as
 * an opaque bare 500 carrying a JSON blob for a message.
 */
export const createStreamExecutionError = (errorData: unknown) => {
  const errorRecord = toRecord(errorData);
  const body = toRecord(errorRecord?.body);
  // A provider runtime error (`AgentRuntimeError.chat`, also what a relayed
  // device call reports) keeps its text under `error.message`.
  const nestedError = toRecord(errorRecord?.error);
  const message =
    pickString(errorRecord?.message) ??
    pickString(body?.message) ??
    pickString(nestedError?.message);
  const error = new Error(
    message ? `LLM stream error: ${message}` : `LLM stream error: ${JSON.stringify(errorData)}`,
  );

  if (errorRecord) {
    const { message: _message, ...details } = errorRecord;
    Object.assign(error, details);

    // Surface the classification under the key the error formatter reads, so a
    // typed stream rejection keeps its code instead of collapsing into a 500.
    const errorType = pickString(errorRecord.errorType) ?? pickString(errorRecord.type);
    if (errorType && KNOWN_ERROR_CODES.has(errorType)) {
      // Hand the payload's `body` over as `_responseBody` in the same step.
      // `formatErrorForState` builds the display body from
      // `_responseBody ?? error ?? <the thrown value>`; without this it would
      // fall through to the Error itself and emit `body: { body: {…}, type,
      // errorType }`, pushing `provider` / `context` one level below the
      // `ChatMessageError.body` contract that the renderers read.
      // Without a `body`, the provider error itself is the display body, shaped
      // as `/webapi/chat` answers it (`{ error, provider }`): the Ollama card
      // reads `body.error.message` to offer downloading a missing model.
      const responseBody =
        body ??
        (nestedError
          ? {
              error: nestedError,
              ...(errorRecord.provider === undefined ? {} : { provider: errorRecord.provider }),
            }
          : undefined);
      Object.assign(error, { errorType, ...(responseBody ? { _responseBody: responseBody } : {}) });
    }
  }

  return error;
};

export class ServerCallLlmAttempt {
  private answerSalvagedFromReasoning = false;
  private readonly attempt: number;
  private readonly base64ImageEvents: Base64ImageData[] = [];
  private readonly chatPayload: ChatStreamPayload;
  private completion?: OnFinishData;
  private readonly contentPartEvents: ContentPartData[] = [];
  private readonly ctx: RuntimeExecutorContext;
  private readonly getToolActivationContext?: ChatMethodOptions['getToolActivationContext'];
  private finishReason?: string;
  private grounding: GroundingSearch | null = null;
  private readonly imageList: ChatImageItem[] = [];
  private readonly maxAttempts: number;
  private readonly messageCount: number;
  private readonly model: string;
  private readonly modelRuntime: Pick<ModelRuntime, 'chat' | 'handleChatStreamError'>;
  private readonly onFirstChunk: () => void;
  private readonly operationLogId: string;
  private readonly provider: string;
  private promptCache?: MessagePromptCache;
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

  constructor({
    agentShareVisitorIds,
    attempt,
    billingAgentId,
    blobStore,
    chatPayload,
    getToolActivationContext,
    clientIp,
    ctx,
    enforceInvocationDeadline,
    events,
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
  }: CreateServerCallLlmAttemptInput) {
    this.attempt = attempt;
    this.chatPayload = chatPayload;
    this.getToolActivationContext = getToolActivationContext;
    this.ctx = ctx;
    this.enforceInvocationDeadline = !!enforceInvocationDeadline;
    this.maxAttempts = maxAttempts;
    this.messageCount = messageCount;
    this.model = model;
    this.modelRuntime = modelRuntime;
    this.onFirstChunk = onFirstChunk;
    this.operationLogId = operationLogId;
    this.provider = provider;
    this.resolved = resolved;
    this.runtimeMetadata = {
      agentShare: agentShareVisitorIds,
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
    try {
      await this.executeModelCall();
    } catch (error) {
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
        },
        onCompletion: async (data) => {
          this.completion = data;
          if (data.usage) this.usage = data.usage;
          // Providers that cache on their own (OpenAI, Kimi, ...) state no lifetime; use the
          // family's known one, but only once the reply shows the channel actually caches.
          const ttlSeconds =
            cacheTTLToSeconds(data.pricingOptions?.lookupParams?.ttl) ??
            (data.usage?.inputCachedTokens
              ? resolveImplicitCacheTTLSeconds(this.model)
              : undefined);
          this.promptCache = ttlSeconds ? { requestStartedAt, ttlSeconds } : undefined;
          if (data.speed) this.speed = data.speed;
          if (data.finishReason) this.finishReason = data.finishReason;
          if (data.reasoning) this.reasoning = data.reasoning;
        },
        onContentPart: async (part) => {
          this.onFirstChunk();
          this.contentPartEvents.push({ ...part });
          await this.streamSink.appendContentPart(part);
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
      signal: this.resolveSignal(),
      user: this.ctx.userId,
    };
    const response = await this.modelRuntime.chat(this.chatPayload, chatOptions);

    try {
      await consumeStreamUntilDone(response);

      if (this.streamError) throw createStreamExecutionError(this.streamError);
    } catch (error) {
      await this.reportStreamFailure(error, chatOptions);
      throw error;
    }
    // Some streams end cleanly on abort instead of throwing; a cut-off answer
    // or half-streamed tool call must not pass as a completed turn.
    if (isInvocationDeadlineAbort(this.deadline?.signal)) throw this.deadline!.signal.reason;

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

  /** The user-stop signal, and the invocation deadline when the host declared one. */
  private resolveSignal(): AbortSignal | undefined {
    const signals = [this.ctx.abortSignal, this.deadline?.signal].filter(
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
    if (isInvocationDeadlineAbort(this.deadline?.signal)) return;
    if (await isOperationInterrupted(this.ctx)) return;

    await this.modelRuntime.handleChatStreamError(error, { options, payload: this.chatPayload });
  }

  private async assertNonEmptyCompletion() {
    const imageCount = this.getOutputImageCount();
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
      toolCallCount: this.toolsCalling.length + this.toolCalls.length,
    });

    if (!isEmpty || (await isOperationInterrupted(this.ctx))) return;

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
      toolCallCount: this.toolsCalling.length + this.toolCalls.length,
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
