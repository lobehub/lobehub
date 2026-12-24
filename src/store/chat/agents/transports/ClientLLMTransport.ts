import type {
  LLMAttemptExecution,
  LLMAttemptInput,
  LLMAttemptOutput,
  LLMCallErrorInput,
  LLMRetryInput,
  LLMRetryPolicy,
  LLMStreamPayload,
  LLMStreamResult,
  LLMTransport,
} from '@lobechat/agent-runtime';
import {
  createLLMErrorClassifier,
  resolveLLMMaxAttempts,
  resolveLLMRetryBudget,
} from '@lobechat/agent-runtime';
import { BRANDING_PROVIDER } from '@lobechat/business-const';
import {
  createStreamExecutionError as createStreamExecutionErrorBase,
  ERROR_CODE_SPECS,
  getErrorCodeSpec,
  isEmptyModelCompletion,
  isOutputLimitReachedWithoutAnswer,
  ModelEmptyError,
  ModelOutputLimitError,
} from '@lobechat/model-runtime/errors';
import type { ChatMessageError, MessageMetadata, ModelReasoning } from '@lobechat/types';
import { ChatErrorType } from '@lobechat/types';
import { t } from 'i18next';

import { chatService } from '@/services/chat';
import { getFileStoreState } from '@/store/file/store';
import { sleep } from '@/utils/sleep';

import type { ChatStore } from '../../store';
import { StreamingHandler } from '../StreamingHandler';
import type { StreamChunk, StreamingResult } from '../types/streaming';
import type { ClientLLMModelParameters } from './ClientContextBuilder';
import type { ClientRuntimeSession } from './ClientRuntimeStreamSink';

const CLIENT_LLM_RETRY_POLICY = {
  noRetryProviders: [BRANDING_PROVIDER],
};

const classifyClientLLMError = createLLMErrorClassifier({
  errorCodeSpecs: Object.values(ERROR_CODE_SPECS),
  getErrorCodeSpec,
});

/**
 * Keeps the error code of a failed request (e.g. `InvalidProviderAPIKey` from `/webapi/chat`) so the
 * conversation shows the matching card instead of the generic 500 one.
 */
const createStreamExecutionError = (errorData: unknown) =>
  errorData instanceof Error ? errorData : createStreamExecutionErrorBase(errorData);

const getGoogleBlockedReason = (error: ChatMessageError): string | undefined => {
  const body = error.body as
    | {
        context?: { finishReason?: unknown; promptFeedback?: { blockReason?: unknown } };
        provider?: unknown;
      }
    | undefined;

  if (body?.provider !== 'google') return undefined;

  const promptFeedbackReason = body.context?.promptFeedback?.blockReason;
  if (typeof promptFeedbackReason === 'string') return promptFeedbackReason;

  const finishReason = body.context?.finishReason;
  return typeof finishReason === 'string' ? finishReason : undefined;
};

const localizeError = (error: ChatMessageError): ChatMessageError => {
  const blockReason = getGoogleBlockedReason(error);
  if (!blockReason) return error;

  const translationKey = `response.GoogleAIBlockReason.${blockReason}`;
  const localized = t(translationKey as any, {
    defaultValue: error.message ?? '',
    ns: 'error',
  }).trim();

  if (!localized || localized === translationKey) return error;

  return {
    ...error,
    body: {
      ...(error.body && typeof error.body === 'object' ? error.body : {}),
      message: localized,
    },
    message: localized,
  };
};

const toChatMessageError = (error: unknown, traceId?: string): ChatMessageError => {
  const record = error && typeof error === 'object' ? (error as Record<string, any>) : {};
  const body = record.body && typeof record.body === 'object' ? record.body : record;

  return localizeError({
    ...record,
    body: { ...body, ...(traceId && { traceId }) },
    message:
      typeof record.message === 'string'
        ? record.message
        : error instanceof Error
          ? error.message
          : String(error),
    type: record.errorType ?? record.type ?? ChatErrorType.UnknownChatFetchError,
  });
};

class ClientLLMRetryPolicy implements LLMRetryPolicy {
  constructor(
    private readonly get: () => ChatStore,
    private readonly operationId: string,
    private readonly session: ClientRuntimeSession,
  ) {}

  classifyError(error: unknown) {
    return classifyClientLLMError(error);
  }

  maxAttempts(provider: string) {
    return resolveLLMMaxAttempts(provider, CLIENT_LLM_RETRY_POLICY);
  }

  onError({ error, interrupted }: LLMCallErrorInput) {
    if (interrupted || !this.session.assistantMessageId) return;

    const localizedError = toChatMessageError(
      error,
      this.get().operations[this.operationId]?.metadata?.traceId,
    );
    if (error && typeof error === 'object') Object.assign(error, localizedError);
    this.get().internal_dispatchMessage(
      {
        id: this.session.assistantMessageId,
        type: 'updateMessage',
        value: { error: localizedError },
      },
      { operationId: this.operationId },
    );

    // callLlm only invokes onError for the terminal attempt. End the operation
    // here so Stop/loading clear with the message error, not after outer completeRun.
    const operation = this.get().operations[this.operationId];
    if (operation?.status === 'running') {
      this.get().failOperation(this.operationId, {
        message: localizedError.message || 'LLM execution failed',
        type: String(localizedError.type ?? 'runtime_error'),
      });

      // Match completeRun's client failed-path topic reset. streamingExecutor
      // writes status:'running' at start; without this, the sidebar keeps the
      // spinner until the outer loop later reaches completeRun.
      const { agentId, groupId, scope, topicId } = operation.context;
      if (topicId && scope !== 'sub_agent') {
        void this.get()
          .updateTopicStatus?.({
            agentId,
            groupId,
            ...(scope === 'group' || scope === 'group_agent' ? { scope } : {}),
            status: 'active',
            topicId,
          })
          ?.catch((error) => {
            console.error('[ClientLLMTransport] topic status reset failed:', error);
          });
      }
    }
  }

  onRetry(_input: LLMRetryInput) {
    // The package publishes the canonical stream_retry event through StreamSink.
  }

  resolveRetryBudget(provider: string) {
    return resolveLLMRetryBudget(provider, CLIENT_LLM_RETRY_POLICY);
  }

  /**
   * Wakes early when the operation is aborted. `callLlm` re-checks for an
   * interrupt right after this resolves, so Stop during a backoff (up to 30s
   * between attempts) ends the run at once instead of keeping the spinner
   * until the delay elapses.
   *
   * An arrow field because `callLlm` invokes it unbound.
   */
  waitForRetry = async (delayMs: number): Promise<void> => {
    const signal = this.get().operations[this.operationId]?.abortController?.signal;
    if (!signal) {
      await sleep(delayMs);
      return;
    }
    if (signal.aborted) return;

    await new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', wake);
        resolve();
      };
      const timer = setTimeout(wake, delayMs);
      signal.addEventListener('abort', wake, { once: true });
    });
  };
}

interface ClientLLMTransportOptions {
  get: () => ChatStore;
  metadata?: Pick<MessageMetadata, 'trigger'>;
  operationId: string;
  session: ClientRuntimeSession;
}

export class ClientLLMTransport implements LLMTransport {
  readonly retryPolicy: LLMRetryPolicy;

  constructor(private readonly context: ClientLLMTransportOptions) {
    this.retryPolicy = new ClientLLMRetryPolicy(context.get, context.operationId, context.session);
  }

  async runAttempt(input: LLMAttemptInput): Promise<LLMAttemptExecution> {
    const operation = this.context.get().operations[this.context.operationId];
    if (!operation) throw new Error(`Operation not found: ${this.context.operationId}`);

    const assistantMessageId = this.context.session.assistantMessageId;
    if (!assistantMessageId) throw new Error('Client call_llm stream started without a message id');

    const { groupId, subAgentId, topicId } = operation.context;
    const agentId = groupId && subAgentId ? subAgentId : operation.context.agentId!;
    const modelParameters = input.context.modelParameters as ClientLLMModelParameters | undefined;
    if (!modelParameters) throw new Error('Client call_llm requires prepared model parameters');

    const offeredToolNames = (input.context.resolvedTools?.tools ?? []).map(
      (tool) => tool.function.name,
    );
    const handler = new StreamingHandler(
      {
        agentId,
        groupId,
        messageId: assistantMessageId,
        operationId: this.context.operationId,
        topicId,
      },
      {
        onContentUpdate: (content, reasoning, contentMetadata) => {
          this.dispatchMessage(assistantMessageId, {
            content,
            reasoning,
            ...(contentMetadata && {
              metadata: {
                isMultimodal: contentMetadata.isMultimodal,
                tempDisplayContent: contentMetadata.tempDisplayContent,
              },
            }),
          });
        },
        onGroundingUpdate: (search) => this.dispatchMessage(assistantMessageId, { search }),
        onImagesUpdate: (imageList) => this.dispatchMessage(assistantMessageId, { imageList }),
        onReasoningComplete: (operationId) => this.context.get().completeOperation(operationId),
        onReasoningStart: () => {
          const { operationId } = this.context.get().startOperation({
            context: { ...operation.context, agentId, messageId: assistantMessageId },
            parentOperationId: this.context.operationId,
            type: 'reasoning',
          });
          this.context.get().associateMessageWithOperation(assistantMessageId, operationId);
          return operationId;
        },
        onReasoningUpdate: (reasoning) => this.dispatchMessage(assistantMessageId, { reasoning }),
        onToolCallsUpdate: (tools) => this.dispatchMessage(assistantMessageId, { tools }),
        toggleToolCallingStreaming: this.context.get().internal_toggleToolCallingStreaming,
        transformToolCalls: (calls) =>
          this.context
            .get()
            .internal_transformToolCalls(calls, offeredToolNames, input.context.resolvedTools),
        uploadBase64Image: (data) =>
          getFileStoreState()
            .uploadBase64FileWithProgress(data, { type: 'message' })
            .then((file) => ({
              alt: file?.filename || file?.id,
              id: file?.id,
              url: file?.url,
            })),
      },
    );

    let finalResult: StreamingResult | undefined;
    let finishData: Parameters<StreamingHandler['handleFinish']>[0] = {};
    let streamError: unknown;
    let firstChunkReceived = false;
    const markFirstChunk = () => {
      if (firstChunkReceived) return;
      firstChunkReceived = true;
      input.onFirstChunk?.();
    };

    try {
      await chatService.getChatCompletion(
        {
          ...modelParameters.params,
          messages: input.context.messages as any,
          model: input.model,
          provider: input.provider,
        },
        {
          ...modelParameters.options,
          metadata: this.context.metadata,
          operationId: this.context.operationId,
          onErrorHandle: (error) => {
            streamError = createStreamExecutionError(error);
          },
          onFinish: async (
            _content,
            { traceId, observationId, toolCalls, reasoning, grounding, usage, speed, type },
          ) => {
            finishData = {
              grounding,
              observationId,
              reasoning,
              speed,
              toolCalls,
              traceId,
              type,
              usage,
            };
            finalResult = await handler.handleFinish(finishData);
          },
          onMessageHandle: async (chunk) => {
            markFirstChunk();
            handler.handleChunk(chunk as StreamChunk);
          },
          signal: operation.abortController.signal,
        },
      );
    } catch (error) {
      streamError = error;
    }

    const interrupted =
      operation.abortController.signal.aborted ||
      this.context.get().operations[this.context.operationId]?.status === 'cancelled';
    if (interrupted && !finishData.type) finishData.type = 'abort';
    if (interrupted && finalResult && !finalResult.finishType) {
      finalResult = {
        ...finalResult,
        finishType: 'abort',
        metadata: { ...finalResult.metadata, finishType: 'abort' },
      };
    }

    finalResult ??= await handler.handleFinish(finishData);
    const output = this.buildAttemptOutput(handler, finalResult, finishData);

    if (streamError && !interrupted) return { error: streamError, ok: false, output };

    const imageCount = output.imageList.length + (output.hasContentImages ? 1 : 0);
    const toolCallCount = output.toolsCalling.length + output.toolCalls.length;
    const isOutputLimitReached = isOutputLimitReachedWithoutAnswer({
      content: output.content,
      finishReason: output.finishReason,
      imageCount,
      toolCallCount,
    });
    const isEmpty = isEmptyModelCompletion({
      content: output.content,
      hasGrounding: !!output.grounding,
      imageCount,
      outputTokens: output.usage?.totalOutputTokens,
      reasoning: output.thinkingContent,
      toolCallCount,
    });

    if ((isEmpty || isOutputLimitReached) && !interrupted) {
      const CompletionError = isOutputLimitReached ? ModelOutputLimitError : ModelEmptyError;
      return {
        error: new CompletionError(undefined, {
          attempt: input.attempt,
          contentLength: output.content.length,
          cost: output.usage?.cost,
          finishReason: output.finishReason,
          imageCount: output.imageList.length,
          maxAttempts: input.maxAttempts,
          model: input.model,
          outputTokens: output.usage?.totalOutputTokens,
          provider: input.provider,
          reasoningLength: output.thinkingContent.length,
          toolCallCount,
        }),
        ok: false,
        output,
      };
    }

    return { ok: true, output };
  }

  async stream(
    payload: LLMStreamPayload,
    handlers?: Parameters<LLMTransport['stream']>[1],
    signal?: AbortSignal,
  ): Promise<LLMStreamResult> {
    let content = '';
    let reasoning = '';
    let usage: LLMStreamResult['usage'];
    let streamError: unknown;

    await chatService.getChatCompletion(payload as any, {
      // Context-compression summaries bill under the run that triggered them.
      operationId: this.context.operationId,
      onErrorHandle: (error) => {
        streamError = createStreamExecutionError(error);
        handlers?.onError?.(streamError);
      },
      onFinish: async (_content, data) => {
        content = _content || content;
        reasoning = data.reasoning?.content || reasoning;
        usage = data.usage;
      },
      onMessageHandle: (chunk) => {
        const streamChunk = chunk as StreamChunk;
        handlers?.onChunk?.(streamChunk);
        if (streamChunk.type === 'text') {
          content += streamChunk.text;
          handlers?.onText?.(streamChunk.text);
        }
        if (streamChunk.type === 'reasoning') reasoning += streamChunk.text;
      },
      signal,
      topicId:
        this.context.get().operations[this.context.operationId]?.context.topicId ?? undefined,
    });

    if (streamError) throw streamError;

    const result = { content, reasoning, usage };
    handlers?.onFinish?.(result);
    return result;
  }

  private buildAttemptOutput(
    handler: StreamingHandler,
    result: StreamingResult,
    finishData: Parameters<StreamingHandler['handleFinish']>[0],
  ): LLMAttemptOutput {
    let content = handler.getOutput();
    let thinkingContent = handler.getThinkingContent();
    let reasoning = result.metadata.reasoning as ModelReasoning | undefined;
    let answerSalvagedFromReasoning = false;
    const isTerminalStop = result.finishType === 'end_turn' || result.finishType === 'stop';

    if (
      isTerminalStop &&
      !content.trim() &&
      thinkingContent.trim() &&
      !handler.hasReasoningImages() &&
      !result.tools?.length &&
      !result.toolCalls?.length
    ) {
      content = thinkingContent;
      thinkingContent = '';
      reasoning = undefined;
      answerSalvagedFromReasoning = true;
    }

    return {
      answerSalvagedFromReasoning,
      content,
      contentParts: handler.getContentParts(),
      finishReason: result.finishType,
      grounding: result.metadata.search ?? null,
      hasContentImages: handler.hasContentImages(),
      hasReasoningImages: handler.hasReasoningImages(),
      imageList: result.metadata.imageList ?? [],
      observationId: finishData.observationId ?? undefined,
      reasoning,
      reasoningParts: handler.getReasoningParts(),
      speed: result.metadata.performance,
      thinkingContent,
      toolCalls: result.toolCalls ?? [],
      toolsCalling: result.tools ?? [],
      traceId: finishData.traceId ?? undefined,
      usage: result.usage,
    };
  }

  private dispatchMessage(id: string, value: Record<string, unknown>) {
    this.context
      .get()
      .internal_dispatchMessage(
        { id, type: 'updateMessage', value },
        { operationId: this.context.operationId },
      );
  }
}
