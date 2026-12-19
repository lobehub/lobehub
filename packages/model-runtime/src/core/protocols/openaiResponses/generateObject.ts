import type { Debugger } from 'debug';
import type OpenAI from 'openai';

import {
  isGPTProResponsesModel,
  supportsGPTResponsesReasoningEffortNone,
} from '../../../providers/openai/modelId';
import type {
  GenerateObjectOptions,
  GenerateObjectPayload,
  GenerateObjectSchema,
} from '../../../types';
import type { OpenAICompatibleRuntimeContext } from '../../openaiCompatible/context';
import type { OpenAICompatibleFactoryOptions } from '../../openaiCompatible/factoryOptions';
import {
  parseStructuredOutputText,
  parseStructuredToolArguments,
  StructuredOutputError,
} from '../../openaiCompatible/structuredOutput';
import type { ChatPayloadForTransformStream } from '../../streams/protocol';
import { convertOpenAIResponseUsage } from '../../usageConverters/openai';
import { convertOpenAIResponseInputs } from './inputs';
import { convertChatCompletionToolToResponseTool } from './tools';

type Runtime = OpenAICompatibleRuntimeContext;
type Factory = OpenAICompatibleFactoryOptions;

type GenerateObjectReasoningParams = Pick<GenerateObjectPayload, 'reasoning_effort' | 'thinking'>;
export const getGenerateObjectResponsesReasoningParams = ({
  model,
  reasoning_effort,
  thinking,
}: GenerateObjectReasoningParams & { model: string }) => {
  if (isGPTProResponsesModel(model)) {
    return reasoning_effort && reasoning_effort !== 'max' ? { reasoning: { effort: 'high' } } : {};
  }

  if (thinking?.type === 'disabled') {
    return supportsGPTResponsesReasoningEffortNone(model) ? { reasoning: { effort: 'none' } } : {};
  }

  return reasoning_effort && reasoning_effort !== 'max'
    ? { reasoning: { effort: reasoning_effort } }
    : {};
};

/**
 * Consume a streaming Responses call and return the terminal `Response`.
 *
 * Endpoints like the ChatGPT Codex backend reject non-streaming structured-output
 * requests with `400 Store must be set to false` / `Stream must be set to true`
 * (#23891), so the request has to go out as an event stream even though the
 * caller wants a single parsed result. The `response.completed` (or
 * `response.incomplete`) event carries the full final response — `output_text`,
 * `output` and `usage` included — which is everything the non-streaming code
 * path reads below.
 */
const consumeResponsesStream = async (
  stream: AsyncIterable<OpenAI.Responses.ResponseStreamEvent>,
  log: Debugger,
): Promise<OpenAI.Responses.Response> => {
  let finalResponse: OpenAI.Responses.Response | undefined;

  for await (const event of stream) {
    if (event.type === 'response.completed' || event.type === 'response.incomplete') {
      finalResponse = event.response;
    } else if (event.type === 'response.failed') {
      throw new StructuredOutputError('streamed structured output failed');
    }
  }

  if (!finalResponse) throw new StructuredOutputError('stream ended without a final response');

  log('reassembled final response from Responses stream');
  return finalResponse;
};

/** Structured output through `text.format: { type: 'json_schema' }`. */
export const generateObjectViaResponses = async (
  runtime: Runtime,
  factory: Factory,
  payload: GenerateObjectPayload,
  processedSchema: GenerateObjectSchema,
  options: GenerateObjectOptions | undefined,
  usagePayload: ChatPayloadForTransformStream,
  log: Debugger,
) => {
  const { messages, model } = payload;

  log('calling responses.create for structured output');
  // Chat Completions content parts are not valid Responses input: a `text` part must
  // become `input_text` and an `image_url` part `input_image`, or the API rejects the
  // whole request. String content survives untouched, which is why text-only callers
  // never hit this.
  const input = await convertOpenAIResponseInputs(messages as any, {
    forceImageBase64: factory.chatCompletion?.forceImageBase64,
    forceVideoBase64: factory.chatCompletion?.forceVideoBase64,
    provider: runtime.id,
    strictToolPairing: true,
  });
  // Backends like the ChatGPT Codex API require structured-output requests to be
  // stored-off and streamed (#23891); opt-in via the factory so every other
  // Responses provider keeps the non-streaming round trip.
  const streamingRequired = !!factory.responses?.structuredOutputStreaming;
  const preparedRequest = runtime.prepareResponsesRequest(
    {
      input,
      model,
      ...getGenerateObjectResponsesReasoningParams(payload),
      ...runtime.resolvePromptCacheKeyParams(model, options?.user),
      text: { format: { strict: true, type: 'json_schema', ...processedSchema } },
      // Responses API replaced `user` with `safety_identifier`; some endpoints reject `user`
      safety_identifier: options?.user,
      ...(streamingRequired && { store: false, stream: true }),
    } as any,
    model,
  );
  const res = streamingRequired
    ? await consumeResponsesStream(
        (await runtime.client!.responses.create(
          preparedRequest.payload as OpenAI.Responses.ResponseCreateParamsStreaming,
          {
            headers: preparedRequest.headers
              ? { ...options?.headers, ...preparedRequest.headers }
              : options?.headers,
            signal: options?.signal,
          },
        )) as AsyncIterable<OpenAI.Responses.ResponseStreamEvent>,
        log,
      )
    : ((await runtime.client!.responses.create(
        preparedRequest.payload as OpenAI.Responses.ResponseCreateParamsNonStreaming,
        {
          headers: preparedRequest.headers
            ? { ...options?.headers, ...preparedRequest.headers }
            : options?.headers,
          signal: options?.signal,
        },
      )) as OpenAI.Responses.Response);

  if (res.usage) {
    await options?.onUsage?.(convertOpenAIResponseUsage(res.usage, usagePayload));
  }

  const text = res.output_text;
  log('received structured output from Responses API, length: %d', text?.length || 0);
  return parseStructuredOutputText(text);
};

/** Force the model to call one of `payload.tools` and return the parsed calls. */
export const generateToolCallsViaResponses = async (
  runtime: Runtime,
  factory: Factory,
  payload: GenerateObjectPayload,
  options: GenerateObjectOptions | undefined,
  usagePayload: ChatPayloadForTransformStream | undefined,
  log: Debugger,
) => {
  const { messages, model, tools } = payload;

  log('calling responses.create for tool calling');
  const reasoningSignatureScope = await runtime.getSignatureScope(
    runtime.getMappedModelId(payload.model),
    'reasoning',
    'responses',
  );
  const input = await convertOpenAIResponseInputs(messages as any, {
    forceImageBase64: factory.chatCompletion?.forceImageBase64,
    forceVideoBase64: factory.chatCompletion?.forceVideoBase64,
    provider: runtime.id,
    reasoningSignatureScope,
    strictToolPairing: true,
  });

  const preparedRequest = runtime.prepareResponsesRequest(
    {
      input,
      model,
      ...runtime.resolvePromptCacheKeyParams(model, options?.user),
      tool_choice: 'required',
      tools: tools!.map(convertChatCompletionToolToResponseTool),
      // Responses API replaced `user` with `safety_identifier`; some endpoints reject `user`
      safety_identifier: options?.user,
      ...(!!factory.responses?.structuredOutputStreaming && { store: false, stream: true }),
    } as any,
    payload.model,
  );
  const res = factory.responses?.structuredOutputStreaming
    ? await consumeResponsesStream(
        (await runtime.client.responses.create(
          preparedRequest.payload as OpenAI.Responses.ResponseCreateParamsStreaming,
          {
            headers: preparedRequest.headers
              ? { ...options?.headers, ...preparedRequest.headers }
              : options?.headers,
            signal: options?.signal,
          },
        )) as AsyncIterable<OpenAI.Responses.ResponseStreamEvent>,
        log,
      )
    : ((await runtime.client.responses.create(
        preparedRequest.payload as OpenAI.Responses.ResponseCreateParamsNonStreaming,
        {
          headers: preparedRequest.headers
            ? { ...options?.headers, ...preparedRequest.headers }
            : options?.headers,
          signal: options?.signal,
        },
      )) as OpenAI.Responses.Response);

  if (res.usage) {
    await options?.onUsage?.(convertOpenAIResponseUsage(res.usage, usagePayload));
  }

  const functionCalls = res.output?.filter((item) => item.type === 'function_call');

  log('received %d function calls from Responses API', functionCalls?.length || 0);

  if (!functionCalls?.length) throw new StructuredOutputError('no tool calls returned');
  return functionCalls.map((item) => ({
    arguments: parseStructuredToolArguments(item.arguments),
    name: item.name,
  }));
};
