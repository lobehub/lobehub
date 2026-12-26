import type { Debugger } from 'debug';
import type OpenAI from 'openai';

import { disableStreamModels } from '../../../providers/openai/modelId';
import type {
  ChatCompletionTool,
  GenerateObjectOptions,
  GenerateObjectPayload,
  GenerateObjectSchema,
} from '../../../types';
import type { OpenAICompatibleRuntimeContext } from '../../openaiCompatible/context';
import type {
  ChatCompletionCreateParamsWithPromptCacheKey,
  OpenAICompatibleFactoryOptions,
} from '../../openaiCompatible/factoryOptions';
import {
  parseStructuredOutputText,
  parseStructuredToolArguments,
  StructuredOutputError,
} from '../../openaiCompatible/structuredOutput';
import type { ChatPayloadForTransformStream } from '../../streams/protocol';
import { convertOpenAIUsage } from '../../usageConverters/openai';
import { convertOpenAIMessages } from './messages';

type Runtime = OpenAICompatibleRuntimeContext;
type Factory = OpenAICompatibleFactoryOptions;

interface CollectedToolCall {
  function?: { arguments: string; name: string };
  id?: string;
  type?: string;
}

interface CollectedChatCompletion {
  content?: string | null;
  toolCalls?: CollectedToolCall[];
  usage?: OpenAI.CompletionUsage | null;
}

const isAsyncIterable = (value: unknown): value is AsyncIterable<OpenAI.ChatCompletionChunk> =>
  value !== null &&
  typeof value === 'object' &&
  typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function';

/**
 * Collect either a streaming `ChatCompletionChunk` iterable or a plain
 * `ChatCompletion` response into a unified shape for structured-output parsing.
 */
export const collectChatCompletionResponse = async (
  response: OpenAI.ChatCompletion | AsyncIterable<OpenAI.ChatCompletionChunk>,
): Promise<CollectedChatCompletion> => {
  if (!isAsyncIterable(response)) {
    const message = response.choices?.[0]?.message;
    return {
      content: message?.content,
      toolCalls: message?.tool_calls as CollectedToolCall[] | undefined,
      usage: response.usage,
    };
  }

  let content = '';
  let hasContent = false;
  let usage: OpenAI.CompletionUsage | undefined;
  const toolCallMap = new Map<
    number,
    { function: { arguments: string; name: string }; id?: string; type: 'function' }
  >();

  for await (const chunk of response) {
    if (chunk && typeof chunk === 'object' && 'error' in chunk && (chunk as any).error) {
      throw (chunk as any).error instanceof Error ? (chunk as any).error : chunk;
    }

    if (chunk.usage) {
      usage = chunk.usage;
    }

    const delta = chunk.choices?.[0]?.delta;
    if (!delta) continue;

    if (typeof delta.content === 'string') {
      content += delta.content;
      hasContent = true;
    }

    if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
      for (const [fallbackIndex, tc] of delta.tool_calls.entries()) {
        if (typeof tc.index === 'number' && tc.index < 0) continue;
        let index = typeof tc.index === 'number' ? tc.index : fallbackIndex;
        let entry = toolCallMap.get(index);
        if (typeof tc.index !== 'number' && tc.id && entry?.id && entry.id !== tc.id) {
          index = toolCallMap.size;
          entry = undefined;
        }
        if (!entry) {
          entry = {
            function: { arguments: '', name: '' },
            id: tc.id,
            type: 'function',
          };
          toolCallMap.set(index, entry);
        }
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.function.name += tc.function.name;
        if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
      }
    }
  }

  const toolCalls =
    toolCallMap.size > 0
      ? [...toolCallMap.entries()].sort(([a], [b]) => a - b).map(([, call]) => call)
      : undefined;

  return {
    content: hasContent ? content : undefined,
    toolCalls,
    usage,
  };
};

type GenerateObjectReasoningParams = Pick<GenerateObjectPayload, 'reasoning_effort' | 'thinking'>;
export const getGenerateObjectReasoningParams = ({
  reasoning_effort,
  thinking,
}: GenerateObjectReasoningParams) =>
  reasoning_effort && thinking?.type !== 'disabled' ? { reasoning_effort } : {};

/**
 * Detect provider 400/422 errors that reject `response_format: { type: 'json_schema' }`.
 * Known message variants from the DeepSeek family (official API and gateways proxying it):
 * - `This response_format type is unavailable now`
 * - `response_format.type \`json_schema\` is unavailable now`
 */
export const isResponseFormatUnsupportedError = (error: unknown): boolean => {
  const err = error as { error?: { message?: unknown }; message?: unknown };
  const message = [err?.message, err?.error?.message]
    .filter((value): value is string => typeof value === 'string')
    .join('\n');
  if (!message) return false;

  return /(?:response_format|json_schema)[^]*?(?:unavailable|not +support)/i.test(message);
};

const convertGenerateObjectMessages = async (
  runtime: Runtime,
  factory: Factory,
  { messages, model }: GenerateObjectPayload,
) => {
  return convertOpenAIMessages(messages as any, {
    forceImageBase64: factory.chatCompletion?.forceImageBase64,
    forceVideoBase64: factory.chatCompletion?.forceVideoBase64,
    model,
    thoughtSignatureScope: await runtime.getSignatureScope(
      runtime.getMappedModelId(model),
      'thought_signature',
      'chat_completions',
    ),
  });
};

const handleGenerateObjectPayload = (
  runtime: Runtime,
  factory: Factory,
  payload: GenerateObjectPayload,
  requestPayload: ChatCompletionCreateParamsWithPromptCacheKey,
) => {
  return factory.generateObject?.handlePayload
    ? factory.generateObject.handlePayload(payload, requestPayload, runtime._options)
    : requestPayload;
};

const shouldStreamGenerateObject = (
  runtime: Runtime,
  factory: Factory,
  requestPayload: ChatCompletionCreateParamsWithPromptCacheKey,
): boolean => {
  // Providers with `excludeUsage` (e.g. Mistral, Cohere) reject `stream_options`,
  // so streaming cannot request `include_usage` and would drop `onUsage` reporting
  // compared to non-streaming responses. Keep them non-streaming.
  if (factory.chatCompletion?.excludeUsage) {
    return false;
  }

  const { model } = requestPayload;
  const mappedModel = runtime.getMappedModelId(model);
  if (disableStreamModels.has(model) || disableStreamModels.has(mappedModel)) {
    return false;
  }

  // Respect providers whose `chatCompletion.handlePayload` explicitly disables
  // streaming for this request shape (e.g. Ai360/Ai21 when `tools` are present,
  // Straico globally, or GitHub/Azure for o1/o3 models) without forwarding
  // chat-only payload mutations into `generateObject`.
  if (factory.chatCompletion?.handlePayload) {
    const candidateModels = mappedModel !== model ? [model, mappedModel] : [model];
    for (const candidateModel of candidateModels) {
      try {
        const probe = factory.chatCompletion.handlePayload(
          {
            messages: [...requestPayload.messages] as any,
            model: candidateModel,
            stream: true,
            ...(requestPayload.tools ? { tools: [...requestPayload.tools] as any } : {}),
          },
          runtime._options,
        ) as { stream?: boolean | null } | undefined;
        if (probe?.stream === false) return false;
      } catch {
        // Ignore chat-only handlePayload assumptions and fall back to streaming.
      }
    }
  }

  return true;
};

const finalizeGenerateObjectPayload = (
  runtime: Runtime,
  factory: Factory,
  payload: GenerateObjectPayload,
  requestPayload: ChatCompletionCreateParamsWithPromptCacheKey,
) => {
  const stream = shouldStreamGenerateObject(runtime, factory, requestPayload);
  const basePayload: ChatCompletionCreateParamsWithPromptCacheKey = stream
    ? {
        ...requestPayload,
        stream: true,
        ...(!factory.chatCompletion?.excludeUsage && {
          stream_options: { include_usage: true },
        }),
      }
    : requestPayload;

  const handled = handleGenerateObjectPayload(runtime, factory, payload, basePayload);

  if (handled.stream !== true && 'stream_options' in handled) {
    const { stream_options: _, ...rest } = handled;
    return runtime.withMappedRequestModel(rest, payload.model);
  }

  return runtime.withMappedRequestModel(handled, payload.model);
};

/**
 * Simulate schema-based structured output through a forced tool call, for
 * providers that do not support `response_format: { type: 'json_schema' }`.
 * Returns the parsed schema object — the same shape as the json_schema path.
 */
export const generateObjectViaToolCalling = async (
  runtime: Runtime,
  factory: Factory,
  payload: GenerateObjectPayload,
  options: GenerateObjectOptions | undefined,
  usagePayload: ChatPayloadForTransformStream,
) => {
  const { schema, model } = payload;

  // Apply schema transformation if configured
  const processedSchema = factory.generateObject?.handleSchema
    ? { ...schema!, schema: factory.generateObject.handleSchema(schema!.schema) }
    : schema!;

  const tool: ChatCompletionTool = {
    function: {
      description:
        processedSchema.description ||
        'Generate structured output according to the provided schema',
      name: processedSchema.name || 'structured_output',
      parameters: processedSchema.schema,
    },
    type: 'function',
  };

  const rawRes = await runtime.client.chat.completions.create(
    finalizeGenerateObjectPayload(runtime, factory, payload, {
      ...getGenerateObjectReasoningParams(payload),
      messages: await convertGenerateObjectMessages(runtime, factory, payload),
      model,
      ...runtime.resolvePromptCacheKeyParams(model, options?.user),
      tool_choice: { function: { name: tool.function.name }, type: 'function' },
      tools: [tool],
      user: options?.user,
    }) as OpenAI.ChatCompletionCreateParams,
    { headers: options?.headers, signal: options?.signal },
  );

  const res = await collectChatCompletionResponse(rawRes);

  if (res.usage) {
    await options?.onUsage?.(convertOpenAIUsage(res.usage, usagePayload));
  }

  // Structural type keeps this compatible across openai SDK majors (v6
  // widened tool_calls to a function/custom union).
  const toolCalls = res.toolCalls;
  const toolCall =
    toolCalls?.find((item) => item.function?.name === tool.function.name) ?? toolCalls?.[0];

  if (!toolCall?.function) throw new StructuredOutputError('no tool calls returned');

  return parseStructuredToolArguments(toolCall.function.arguments);
};

/** Structured output through `response_format: { type: 'json_schema' }`. */
export const generateObjectViaJsonSchema = async (
  runtime: Runtime,
  factory: Factory,
  payload: GenerateObjectPayload,
  processedSchema: GenerateObjectSchema,
  options: GenerateObjectOptions | undefined,
  usagePayload: ChatPayloadForTransformStream,
  log: Debugger,
) => {
  const { model } = payload;

  log('calling chat.completions.create for structured output');
  let res: CollectedChatCompletion;
  try {
    const rawRes = await runtime.client.chat.completions.create(
      finalizeGenerateObjectPayload(runtime, factory, payload, {
        ...getGenerateObjectReasoningParams(payload),
        messages: await convertGenerateObjectMessages(runtime, factory, payload),
        model,
        response_format: { json_schema: processedSchema, type: 'json_schema' },
        ...runtime.resolvePromptCacheKeyParams(model, options?.user),
        user: options?.user,
      }) as OpenAI.ChatCompletionCreateParams,
      { headers: options?.headers, signal: options?.signal },
    );
    res = await collectChatCompletionResponse(rawRes);
  } catch (error) {
    // Gateways can serve json_schema-incapable upstreams under arbitrary
    // model ids (e.g. OpenCode Zen's `big-pickle` proxies DeepSeek), which
    // the model-id detection above cannot catch. Retry once via forced
    // tool calling when the upstream rejects the response_format type.
    if (!isResponseFormatUnsupportedError(error)) throw error;

    log('provider rejected json_schema response_format, retrying via tool calling');
    return await generateObjectViaToolCalling(runtime, factory, payload, options, usagePayload);
  }
  if (res.usage) {
    await options?.onUsage?.(convertOpenAIUsage(res.usage, usagePayload));
  }

  const text = res.content;

  log('received structured output from Chat Completions API, length: %d', text?.length || 0);

  return parseStructuredOutputText(text);
};

/** Force the model to call one of `payload.tools` and return the parsed calls. */
export const generateToolCallsViaChatCompletions = async (
  runtime: Runtime,
  factory: Factory,
  payload: GenerateObjectPayload,
  options: GenerateObjectOptions | undefined,
  usagePayload: ChatPayloadForTransformStream | undefined,
  log: Debugger,
) => {
  const { model, tools } = payload;

  log('calling chat.completions.create for tool calling');
  const msgs = await convertGenerateObjectMessages(runtime, factory, payload);

  const rawRes = await runtime.client.chat.completions.create(
    finalizeGenerateObjectPayload(runtime, factory, payload, {
      ...getGenerateObjectReasoningParams(payload),
      messages: msgs,
      model,
      ...runtime.resolvePromptCacheKeyParams(model, options?.user),
      tool_choice: 'required',
      tools,
      user: options?.user,
    }) as OpenAI.ChatCompletionCreateParams,
    { headers: options?.headers, signal: options?.signal },
  );

  const res = await collectChatCompletionResponse(rawRes);

  if (res.usage) {
    await options?.onUsage?.(convertOpenAIUsage(res.usage, usagePayload));
  }

  const toolCalls = res.toolCalls;
  if (!toolCalls?.length) throw new StructuredOutputError('no tool calls returned');

  return toolCalls.map((item) => {
    if (!('function' in item) || !item.function) {
      throw new StructuredOutputError('function tool call required');
    }
    return {
      arguments: parseStructuredToolArguments(item.function.arguments),
      name: item.function.name,
    };
  });
};
