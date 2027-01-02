import type { ChatCitationItem, ChatMessageError } from '@lobechat/types';
import type OpenAI from 'openai';
import type { Stream } from 'openai/streaming';

import { AgentRuntimeErrorType } from '../../../types/error';
import { serializeScopedSignature } from '../../../utils/signatureScope';
import { eventCallbacksStage, modelEventStage, sseEncoderStage } from '../../streams/events';
import { fuseStages } from '../../streams/fuse';
import type {
  ChatPayloadForTransformStream,
  StreamContext,
  StreamProtocolChunk,
  StreamProtocolToolCallChunk,
  StreamToolCallChunkData,
} from '../../streams/protocol';
import {
  convertIterableToStream,
  FIRST_CHUNK_ERROR_KEY,
  firstErrorStage,
  tokenSpeedStage,
} from '../../streams/protocol';
import { recordProviderReportedCost } from '../../streams/providerReportedCost';
import { convertOpenAIResponseUsage } from '../../usageConverters';
import type { OpenAIStreamOptions } from '../openaiChatCompletions/stream';

const toResponsesError = (error: { code?: string | null; message?: string | null }) =>
  ({
    body: error,
    message: error.message || error.code || 'The provider reported an error mid-stream.',
    type: AgentRuntimeErrorType.ProviderBizError,
  }) satisfies ChatMessageError;

type ResponsesStreamContext = StreamContext & {
  emittedRefusalParts?: Set<string>;
  emittedTextParts?: Set<string>;
  hasUnkeyedText?: boolean;
  nextContentIndex?: number;
  nextOutputIndex?: number;
  pendingText?: { chunk: StreamProtocolChunk; contentIndex: number; outputIndex: number }[];
  responseTools?: Map<number, { id: string; index: number; name: string; namespace?: string }>;
};

// Compatible providers may omit the item ID on a delta or done event.
// Track both identifiers so a later snapshot can still match the same part.
const markTextPart = (
  context: ResponsesStreamContext,
  itemId: string,
  outputIndex: number,
  contentIndex = 0,
) => {
  if (context.hasUnkeyedText) return false;

  const keys: string[] = [];
  if (itemId) keys.push(`id:${itemId}:${contentIndex}`);
  if (outputIndex !== undefined) keys.push(`index:${outputIndex}:${contentIndex}`);

  // Non-streaming responses synthesize anonymous deltas before replaying output.
  if (!keys.length) context.hasUnkeyedText = true;
  const seen = (context.emittedTextParts ??= new Set());
  const fresh = !keys.some((key) => seen.has(key));
  for (const key of keys) seen.add(key);
  return fresh;
};

// Text callbacks and SSE are append-only. Stream the contiguous prefix immediately,
// but keep a sparse suffix until a snapshot establishes its order.
const orderedText = (
  context: ResponsesStreamContext,
  id: string,
  text: string,
  outputIndex = 0,
  contentIndex = 0,
): StreamProtocolChunk[] => {
  const chunk: StreamProtocolChunk = { data: text, id, type: 'text' };
  if (!text) return [chunk];
  const nextContent = context.nextContentIndex ?? 0;
  if (
    outputIndex > (context.nextOutputIndex ?? 0) ||
    contentIndex > nextContent ||
    context.pendingText?.length
  ) {
    context.pendingText ??= [];
    context.pendingText.push({ chunk, contentIndex, outputIndex });
    return [];
  }

  if (contentIndex === nextContent) context.nextContentIndex = nextContent + 1;
  return [chunk];
};

const flushText = (context: ResponsesStreamContext): StreamProtocolChunk[] => {
  const pending = context.pendingText;
  if (!pending?.length) return [];

  context.pendingText = undefined;
  return pending
    .sort((a, b) => a.outputIndex - b.outputIndex || a.contentIndex - b.contentIndex)
    .map((part) => part.chunk);
};

// Some compatible providers send text only in final events. Each snapshot repeats
// the whole part, so never append it to text already streamed for that part.
const collectFinalText = (
  context: ResponsesStreamContext,
  item: OpenAI.Responses.ResponseOutputItem,
  outputIndex: number,
): StreamProtocolChunk[] => {
  if (item.type !== 'message' || item.role !== 'assistant') return [];

  const chunks: StreamProtocolChunk[] = [];
  item.content?.forEach((part, index) => {
    if (part.type !== 'output_text' || !part.text) return;

    if (!markTextPart(context, item.id, outputIndex, index)) return;

    chunks.push(...orderedText(context, item.id, part.text, outputIndex, index));
  });
  return chunks;
};

const transformOpenAIStream = (
  chunk:
    | OpenAI.Responses.ResponseStreamEvent
    | {
        delta: string;
        item_id: string;
        type: 'response.reasoning_text.delta';
      }
    | {
        annotation: {
          end_index: number;
          start_index: number;
          title: string;
          type: 'url_citation';
          url: string;
        };
        item_id: string;
        type: 'response.output_text.annotation.added';
      },
  streamContext: ResponsesStreamContext,
  payload?: ChatPayloadForTransformStream,
): StreamProtocolChunk | StreamProtocolChunk[] => {
  // handle the first chunk error
  if (FIRST_CHUNK_ERROR_KEY in chunk) {
    delete chunk[FIRST_CHUNK_ERROR_KEY];
    // @ts-ignore
    delete chunk['name'];
    // @ts-ignore
    delete chunk['stack'];

    const errorData = {
      body: chunk,
      message:
        'message' in chunk
          ? typeof chunk.message === 'string'
            ? chunk.message
            : JSON.stringify(chunk)
          : JSON.stringify(chunk),
      type:
        'errorType' in chunk
          ? (chunk.errorType as typeof AgentRuntimeErrorType.ProviderBizError)
          : AgentRuntimeErrorType.ProviderBizError,
    } satisfies ChatMessageError;
    return { data: errorData, id: 'first_chunk_error', type: 'error' };
  }

  try {
    switch (chunk.type) {
      case 'response.created': {
        streamContext.id = chunk.response.id;
        streamContext.returnedCitationArray = [];

        return { data: chunk.response.status, id: streamContext.id, type: 'data' };
      }

      case 'response.output_item.added': {
        switch (chunk.item.type) {
          case 'custom_tool_call':
          case 'function_call': {
            streamContext.toolIndex =
              typeof streamContext.toolIndex === 'undefined' ? 0 : streamContext.toolIndex + 1;
            streamContext.tool = {
              id: chunk.item.call_id,
              index: streamContext.toolIndex,
              name: chunk.item.name,
            };
            const namespace = chunk.item.namespace ? { namespace: chunk.item.namespace } : {};
            streamContext.responseTools ??= new Map();
            streamContext.responseTools.set(chunk.output_index, {
              ...streamContext.tool,
              ...namespace,
            });

            return {
              data: [
                {
                  function: {
                    // Volcengine Ark leaves the field out here and only streams deltas.
                    arguments:
                      (chunk.item.type === 'custom_tool_call'
                        ? chunk.item.input
                        : chunk.item.arguments) ?? '',
                    name: chunk.item.name,
                  },
                  ...namespace,
                  id: chunk.item.call_id,
                  index: streamContext.toolIndex!,
                  type: chunk.item.type === 'custom_tool_call' ? 'custom' : 'function',
                } satisfies StreamToolCallChunkData,
              ],
              id: streamContext.id,
              type: 'tool_calls',
            } satisfies StreamProtocolToolCallChunk;
          }
        }

        return { data: chunk.item, id: streamContext.id, type: 'data' };
      }

      case 'response.custom_tool_call_input.delta':
      case 'response.function_call_arguments.delta': {
        const tool = streamContext.responseTools?.get(chunk.output_index) ?? streamContext.tool;
        return {
          data: [
            {
              function: { arguments: chunk.delta, name: tool?.name },
              id: tool?.id,
              index: tool?.index ?? streamContext.toolIndex!,
              type: chunk.type === 'response.custom_tool_call_input.delta' ? 'custom' : 'function',
            } satisfies StreamToolCallChunkData,
          ],
          id: streamContext.id,
          type: 'tool_calls',
        } satisfies StreamProtocolToolCallChunk;
      }
      case 'response.output_text.delta': {
        if (chunk.delta)
          markTextPart(streamContext, chunk.item_id, chunk.output_index, chunk.content_index);
        return orderedText(
          streamContext,
          chunk.item_id,
          chunk.delta,
          chunk.output_index,
          chunk.content_index,
        );
      }

      case 'response.output_text.done': {
        if (
          !chunk.text ||
          !markTextPart(streamContext, chunk.item_id, chunk.output_index, chunk.content_index)
        )
          return { data: chunk, id: streamContext.id, type: 'data' };

        return orderedText(
          streamContext,
          chunk.item_id,
          chunk.text,
          chunk.output_index,
          chunk.content_index,
        );
      }

      case 'response.refusal.delta':
      case 'response.refusal.done': {
        const text = chunk.type === 'response.refusal.delta' ? chunk.delta : chunk.refusal;
        if (!text) return [];

        // The done event repeats the full refusal. Use it only for parts without deltas.
        const part = `${chunk.item_id}:${chunk.content_index}`;
        streamContext.emittedRefusalParts ??= new Set();
        if (chunk.type === 'response.refusal.done' && streamContext.emittedRefusalParts.has(part))
          return [];

        streamContext.emittedRefusalParts.add(part);
        return { data: text, id: chunk.item_id, type: 'text' };
      }

      case 'response.reasoning_summary_part.added': {
        if (!streamContext.startReasoning) {
          streamContext.startReasoning = true;
          return { data: '', id: chunk.item_id, type: 'reasoning' };
        } else {
          return { data: '\n', id: chunk.item_id, type: 'reasoning' };
        }
      }

      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta': {
        return { data: chunk.delta, id: chunk.item_id, type: 'reasoning' };
      }

      case 'response.output_text.annotation.added': {
        // OpenAI SDK v6 types the annotation payload as `unknown`; narrow to the URL-citation shape we read.
        const citations = chunk.annotation as { title?: string; url?: string };

        if (streamContext.returnedCitationArray) {
          streamContext.returnedCitationArray.push({
            title: citations.title,
            url: citations.url,
          } as ChatCitationItem);
        }

        return { data: null, id: chunk.item_id, type: 'text' };
      }

      case 'response.output_item.done': {
        const chunks = collectFinalText(streamContext, chunk.item, chunk.output_index);
        // An empty message may still gain text in response.completed.
        const emptyMessage = chunk.item.type === 'message' && !chunk.item.content?.length;
        if (!emptyMessage && chunk.output_index === (streamContext.nextOutputIndex ?? 0)) {
          streamContext.nextOutputIndex = chunk.output_index + 1;
          streamContext.nextContentIndex = 0;
        }
        if (chunk.item.type === 'reasoning') {
          const scopedEncryptedContent = chunk.item.encrypted_content
            ? serializeScopedSignature(
                chunk.item.encrypted_content,
                payload?.reasoningSignatureScope,
                'reasoning',
              )
            : undefined;
          const hasSummaryText = chunk.item.summary?.some(({ text }) => !!text);

          // Encrypted reasoning without a verifiable scope stays fail-closed (#17694):
          // never expose the raw provider payload to persistence.
          if (!scopedEncryptedContent && !hasSummaryText)
            return { data: null, id: chunk.item.id, type: 'text' };

          const chunks: StreamProtocolChunk[] = [
            {
              data: {
                ...chunk.item,
                encrypted_content: scopedEncryptedContent,
              },
              id: chunk.item.id,
              type: 'reasoning_response_item',
            },
          ];

          /**
           * Dual-emit the scope-serialized payload on the legacy string-only event so
           * already-released clients keep single-item reasoning continuation. New clients
           * prefer `responseItems` on replay, so the redundancy is harmless.
           */
          if (scopedEncryptedContent)
            chunks.push({
              data: scopedEncryptedContent,
              id: chunk.item.id,
              type: 'reasoning_signature',
            });

          return chunks;
        }

        if (streamContext.returnedCitationArray?.length) {
          chunks.push({
            data: { citations: streamContext.returnedCitationArray },
            id: chunk.item.id,
            type: 'grounding',
          });
        }

        return chunks.length ? chunks : { data: null, id: chunk.item.id, type: 'text' };
      }

      case 'response.completed': {
        const chunks =
          chunk.response.output?.flatMap((item, index) =>
            collectFinalText(streamContext, item, index),
          ) ?? [];
        for (const part of flushText(streamContext)) chunks.push(part);
        if (chunk.response.usage) {
          delete streamContext.usageMissingDiagnostics;
          chunks.push({
            data: convertOpenAIResponseUsage(chunk.response.usage, payload),
            id: chunk.response.id,
            type: 'usage',
          });
          return chunks;
        }

        streamContext.usageMissingDiagnostics = {
          apiMode: 'responses',
          hasUsageMetadata: false,
          includeUsageRequested: payload?.includeUsageRequested,
          model: payload?.model,
          provider: payload?.provider,
          responseId: chunk.response.id,
          source: 'openai_responses',
          terminalEventType: chunk.type,
          terminalStatus: chunk.response.status,
        };

        chunks.push({ data: chunk, id: streamContext.id, type: 'data' });
        return chunks;
      }

      /**
       * Terminal failure events. Passing them through as plain `data` let the stream close
       * normally with no content, no usage and no finish reason, so a failed or rate-limited
       * response was reported as an empty completion — non-retryable, and without the
       * upstream's own explanation.
       */
      case 'response.failed': {
        const { error, usage } = chunk.response;
        const failure = toResponsesError(
          error ?? { message: 'The provider reported the response as failed.' },
        );
        const failureChunk = { data: failure, id: streamContext.id, type: 'error' } as const;
        if (!usage) return failureChunk;

        return [
          {
            data: convertOpenAIResponseUsage(usage, payload),
            id: streamContext.id,
            type: 'usage',
          },
          failureChunk,
        ];
      }

      case 'error': {
        return { data: toResponsesError(chunk), id: streamContext.id, type: 'error' };
      }

      /**
       * An incomplete response is still billed. Surface its usage and reason so a turn that hit
       * `max_output_tokens` during reasoning reads as a length stop rather than an unbilled drop.
       */
      case 'response.incomplete': {
        const { incomplete_details, usage } = chunk.response;
        const reason = incomplete_details?.reason;
        const stopChunk = {
          data: reason === 'max_output_tokens' ? 'length' : (reason ?? 'incomplete'),
          id: streamContext.id,
          type: 'stop',
        } as const;
        if (!usage) return stopChunk;

        return [
          {
            data: convertOpenAIResponseUsage(usage, payload),
            id: streamContext.id,
            type: 'usage',
          },
          stopChunk,
        ];
      }

      default: {
        return { data: chunk, id: streamContext.id, type: 'data' };
      }
    }
  } catch (e) {
    const errorName = 'StreamChunkError';
    console.error(`[${errorName}]`, e);
    console.error(`[${errorName}] raw chunk:`, chunk);

    const err = e as Error;

    const errorData = {
      body: {
        message:
          'chat response streaming chunk parse error, please contact your API Provider to fix it.',
        context: { error: { message: err.message, name: err.name }, chunk },
      },
      type: errorName,
    } as ChatMessageError;

    return { data: errorData, id: streamContext.id, type: 'error' };
  }
};

export const OpenAIResponsesStream = (
  stream: Stream<OpenAI.Responses.ResponseStreamEvent> | ReadableStream,
  {
    callbacks,
    bizErrorTypeTransformer,
    inputStartAt,
    enableStreaming = true,
    payload,
  }: OpenAIStreamOptions = {},
) => {
  const streamStack: ResponsesStreamContext = { id: '' };

  const readableStream =
    stream instanceof ReadableStream
      ? stream
      : convertIterableToStream(stream, { model: payload?.model, provider: payload?.provider });

  // use closure to pass payload to transformOpenAIStream
  const transformWithPayload: typeof transformOpenAIStream = (chunk, streamContext) => {
    recordProviderReportedCost(streamStack, chunk);
    return transformOpenAIStream(chunk, streamContext, payload);
  };

  return (
    readableStream
      // 1. handle the first error if exist
      // provider like huggingface or minimax will return error in the stream,
      // so in the first Transformer, we need to handle the error
      .pipeThrough(
        fuseStages<any, Uint8Array>([
          firstErrorStage(bizErrorTypeTransformer, payload?.provider),
          tokenSpeedStage(transformWithPayload, {
            enableStreaming,
            inputStartAt,
            streamStack,
          }),
          // Abort, provider errors and bare EOF can all bypass response.completed.
          {
            flush(output) {
              for (const part of flushText(streamStack)) output.enqueue(part);
            },
            transform(chunk: StreamProtocolChunk, output) {
              if (chunk.type === 'stop' || chunk.type === 'error' || chunk.type === 'usage') {
                for (const part of flushText(streamStack)) output.enqueue(part);
              }
              output.enqueue(chunk);
            },
          },
          modelEventStage((c) => c, streamStack),
          eventCallbacksStage(callbacks, { streamStack }),
          sseEncoderStage(),
        ]),
      )
  );
};
