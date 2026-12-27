import type {
  ChatStreamPayload,
  ChatToolChoice,
  OpenAIChatMessage,
  UserMessageContentPart,
} from '@lobechat/model-runtime';
import { isRecord } from '@lobechat/utils/object';

import { ApiException } from '../common/errors';
import type { ProtocolEvent } from './heterogeneous-direct.stream';
import { parseProtocolStream } from './heterogeneous-direct.stream';
import type { GatewayResult, GatewayUsage } from './model-gateway.result';
import {
  textDeltaOf,
  toFinishReason,
  toGatewayUsage,
  toolCallDeltasOf,
} from './model-gateway.result';

const REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

const invalid = (message: string, path: string) =>
  new ApiException(400, 'validation_error', `Invalid request: ${message}`, [{ message, path }]);

const numberOf = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** Text and image parts pass through; audio and file parts have no runtime equivalent. */
const contentOf = (content: unknown): OpenAIChatMessage['content'] => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = content.flatMap<UserMessageContentPart>((part) => {
    if (!isRecord(part)) return [];
    if (part.type === 'text' && typeof part.text === 'string') {
      return [{ text: part.text, type: 'text' }];
    }
    if (part.type === 'image_url') {
      const image = isRecord(part.image_url) ? part.image_url : undefined;
      const url = typeof part.image_url === 'string' ? part.image_url : image?.url;
      if (typeof url !== 'string') return [];
      const detail = image?.detail;
      return [
        {
          image_url: {
            url,
            ...(detail === 'auto' || detail === 'high' || detail === 'low' ? { detail } : {}),
          },
          type: 'image_url',
        },
      ];
    }
    return [];
  });
  return parts.every((part) => part.type === 'text')
    ? parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
    : parts;
};

const toolCallsOf = (value: unknown): OpenAIChatMessage['tool_calls'] => {
  if (!Array.isArray(value)) return undefined;
  const calls = value.flatMap((call) => {
    const fn = isRecord(call) && isRecord(call.function) ? call.function : undefined;
    if (!isRecord(call) || typeof call.id !== 'string' || typeof fn?.name !== 'string') return [];
    return [
      {
        function: {
          arguments:
            typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
          name: fn.name,
        },
        id: call.id,
        type: 'function' as const,
      },
    ];
  });
  return calls.length ? calls : undefined;
};

const toolChoiceOf = (value: unknown): ChatToolChoice | undefined => {
  if (value === 'auto' || value === 'none' || value === 'required') return value;
  if (isRecord(value) && isRecord(value.function) && typeof value.function.name === 'string') {
    return { function: { name: value.function.name }, type: 'function' };
  }
  return undefined;
};

const responseFormatOf = (value: unknown): ChatStreamPayload['response_format'] => {
  if (!isRecord(value)) return undefined;
  if (value.type === 'json_object') return { type: 'json_object' };
  const schema = isRecord(value.json_schema) ? value.json_schema : undefined;
  if (value.type === 'json_schema' && typeof schema?.name === 'string' && isRecord(schema.schema)) {
    return {
      json_schema: {
        name: schema.name,
        schema: schema.schema,
        ...(typeof schema.strict === 'boolean' ? { strict: schema.strict } : {}),
      },
      type: 'json_schema',
    };
  }
  return undefined;
};

/**
 * An OpenAI Chat Completions request as the runtime payload. `model` is set by
 * the caller once the requested id is resolved to a provider's model.
 */
export const normalizeChatCompletionsRequest = (
  request: Record<string, unknown>,
): Omit<ChatStreamPayload, 'model'> => {
  if (!Array.isArray(request.messages) || request.messages.length === 0) {
    throw invalid('messages must be a non-empty array', 'json.messages');
  }
  const messages = request.messages.flatMap<OpenAIChatMessage>((message, index) => {
    if (!isRecord(message))
      throw invalid('each message must be an object', `json.messages.${index}`);
    switch (message.role) {
      case 'system':
      case 'developer': {
        return [{ content: contentOf(message.content), role: 'system' }];
      }
      case 'user': {
        return [{ content: contentOf(message.content), role: 'user' }];
      }
      case 'assistant': {
        const toolCalls = toolCallsOf(message.tool_calls);
        return [
          {
            content: contentOf(message.content),
            role: 'assistant',
            ...(toolCalls ? { tool_calls: toolCalls } : {}),
          },
        ];
      }
      case 'tool': {
        if (typeof message.tool_call_id !== 'string') {
          throw invalid('tool messages need tool_call_id', `json.messages.${index}.tool_call_id`);
        }
        return [
          { content: contentOf(message.content), role: 'tool', tool_call_id: message.tool_call_id },
        ];
      }
      default: {
        throw invalid(`unsupported role '${String(message.role)}'`, `json.messages.${index}.role`);
      }
    }
  });

  const tools = Array.isArray(request.tools)
    ? request.tools.flatMap((tool) => {
        const fn = isRecord(tool) && isRecord(tool.function) ? tool.function : undefined;
        if (!isRecord(tool) || tool.type !== 'function' || typeof fn?.name !== 'string') return [];
        return [
          {
            function: {
              description: typeof fn.description === 'string' ? fn.description : undefined,
              name: fn.name,
              parameters: isRecord(fn.parameters) ? fn.parameters : {},
            },
            type: 'function' as const,
          },
        ];
      })
    : undefined;
  const reasoningEffort =
    typeof request.reasoning_effort === 'string' && REASONING_EFFORTS.has(request.reasoning_effort)
      ? (request.reasoning_effort as ChatStreamPayload['reasoning_effort'])
      : undefined;
  const toolChoice = toolChoiceOf(request.tool_choice);
  const responseFormat = responseFormatOf(request.response_format);

  return {
    frequency_penalty: numberOf(request.frequency_penalty),
    max_tokens: numberOf(request.max_completion_tokens) ?? numberOf(request.max_tokens),
    messages,
    presence_penalty: numberOf(request.presence_penalty),
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    ...(responseFormat ? { response_format: responseFormat } : {}),
    stream: true,
    temperature: numberOf(request.temperature),
    ...(toolChoice ? { tool_choice: toolChoice } : {}),
    ...(tools?.length ? { tools } : {}),
    top_p: numberOf(request.top_p),
  };
};

const toOpenAIUsage = (usage: GatewayUsage | undefined) => ({
  completion_tokens: usage?.outputTokens ?? 0,
  ...(usage?.reasoningTokens === undefined
    ? {}
    : { completion_tokens_details: { reasoning_tokens: usage.reasoningTokens } }),
  prompt_tokens: usage?.inputTokens ?? 0,
  prompt_tokens_details: { cached_tokens: usage?.cachedInputTokens ?? 0 },
  total_tokens: usage?.totalTokens ?? 0,
});

export interface ChatCompletionMeta {
  created: number;
  id: string;
  model: string;
}

/** The non-streaming `chat.completion` object of one assembled turn. */
export const buildChatCompletion = (result: GatewayResult, meta: ChatCompletionMeta) => ({
  choices: [
    {
      finish_reason: result.finishReason,
      index: 0,
      logprobs: null,
      message: {
        content: result.text || (result.toolCalls.length ? null : ''),
        ...(result.reasoning ? { reasoning_content: result.reasoning } : {}),
        refusal: null,
        role: 'assistant' as const,
        ...(result.toolCalls.length
          ? {
              tool_calls: result.toolCalls.map(({ arguments: args, id, name }) => ({
                function: { arguments: args, name },
                id,
                type: 'function' as const,
              })),
            }
          : {}),
      },
    },
  ],
  created: meta.created,
  id: meta.id,
  model: meta.model,
  object: 'chat.completion' as const,
  usage: toOpenAIUsage(result.usage),
});

const data = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

/**
 * Re-encode the runtime's protocol stream as `chat.completion.chunk` events.
 * Reasoning goes out as `delta.reasoning_content`, the field OpenAI-compatible
 * reasoning providers use. With `includeUsage` a final chunk with empty
 * `choices` carries the usage, as `stream_options.include_usage` asks.
 */
export const encodeChatCompletionsStream = (
  source: ReadableStream<Uint8Array>,
  meta: ChatCompletionMeta & { includeUsage?: boolean },
) => {
  const chunk = (delta: Record<string, unknown>, finishReason: string | null = null) =>
    data({
      choices: [{ delta, finish_reason: finishReason, index: 0, logprobs: null }],
      created: meta.created,
      id: meta.id,
      model: meta.model,
      object: 'chat.completion.chunk',
    });
  // Runtime tool indexes are not guaranteed to start at 0 or be contiguous.
  const toolIndexes = new Map<number, number>();
  let failed = false;
  let rawStop: string | undefined;
  let usage: GatewayUsage | undefined;

  return parseProtocolStream(source)
    .pipeThrough(
      new TransformStream<ProtocolEvent, string>({
        flush(controller) {
          if (!failed) {
            controller.enqueue(chunk({}, toFinishReason(rawStop, toolIndexes.size > 0)));
            if (meta.includeUsage) {
              controller.enqueue(
                data({
                  choices: [],
                  created: meta.created,
                  id: meta.id,
                  model: meta.model,
                  object: 'chat.completion.chunk',
                  usage: toOpenAIUsage(usage),
                }),
              );
            }
          }
          controller.enqueue('data: [DONE]\n\n');
        },
        start(controller) {
          controller.enqueue(chunk({ content: '', role: 'assistant' }));
        },
        transform(event, controller) {
          if (failed) return;
          const delta = textDeltaOf(event);
          if (delta) {
            if (delta.content) {
              controller.enqueue(
                chunk(
                  delta.reasoning
                    ? { reasoning_content: delta.content }
                    : { content: delta.content },
                ),
              );
            }
            return;
          }
          const toolDeltas = toolCallDeltasOf(event);
          if (toolDeltas.length) {
            controller.enqueue(
              chunk({
                tool_calls: toolDeltas.map((tool) => {
                  let index = toolIndexes.get(tool.index);
                  const isNew = index === undefined;
                  if (index === undefined) {
                    index = toolIndexes.size;
                    toolIndexes.set(tool.index, index);
                  }
                  return {
                    function: {
                      arguments: tool.arguments ?? '',
                      ...(isNew ? { name: tool.name ?? '' } : {}),
                    },
                    index,
                    ...(isNew ? { id: tool.id ?? `call_${index}`, type: 'function' } : {}),
                  };
                }),
              }),
            );
            return;
          }
          if (event.type === 'usage' && isRecord(event.data)) {
            usage = toGatewayUsage(event.data);
          } else if (event.type === 'stop' && typeof event.data === 'string') {
            if (!rawStop && event.data !== 'message_stop') rawStop = event.data;
          } else if (event.type === 'error') {
            failed = true;
            controller.enqueue(
              data({
                error: {
                  code: null,
                  message: isRecord(event.data)
                    ? String(event.data.message || 'Model request failed')
                    : String(event.data),
                  param: null,
                  type: 'api_error',
                },
              }),
            );
          }
        },
      }),
    )
    .pipeThrough(new TextEncoderStream());
};
