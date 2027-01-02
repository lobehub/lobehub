import type { ChatCitationItem, ChatMessageError } from '@lobechat/types';
import type OpenAI from 'openai';
import type { Stream } from 'openai/streaming';

import type { ChatStreamCallbacks } from '../../../types';
import type { ILobeAgentRuntimeErrorType } from '../../../types/error';
import { AgentRuntimeErrorType } from '../../../types/error';
import { isErrorCausedByContentFilter } from '../../../utils/isErrorCausedByContentFilter';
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
  generateToolCallId,
  tokenSpeedStage,
} from '../../streams/protocol';
import { recordProviderReportedCost } from '../../streams/providerReportedCost';
import { convertOpenAIUsage } from '../../usageConverters';

/**
 * Extended type for OpenAI tool calls that includes provider-specific extensions
 * like OpenRouter's thoughtSignature for Gemini models
 */
type OpenAIExtendedToolCall = OpenAI.ChatCompletionChunk.Choice.Delta.ToolCall & {
  thoughtSignature?: string;
};

/**
 * Type guard to check if a tool call has thoughtSignature
 */
const hasThoughtSignature = (
  toolCall: OpenAI.ChatCompletionChunk.Choice.Delta.ToolCall,
): toolCall is OpenAIExtendedToolCall => {
  return 'thoughtSignature' in toolCall && typeof toolCall.thoughtSignature === 'string';
};

/**
 * Drop citations without a valid url. Some providers (e.g. OpenRouter's built-in
 * web search) emit empty citation objects like `{}`, which would otherwise break
 * downstream rendering (`new URL(undefined)`) and message persistence (Zod requires
 * `url` to be a string). See https://github.com/lobehub/lobehub/issues/15043
 */
const filterValidCitations = (citations: ChatCitationItem[]): ChatCitationItem[] =>
  citations.filter((citation) => !!citation?.url);

// Process markdown base64 images: extract URLs and clean text in one pass
const processMarkdownBase64Images = (text: string): { cleanedText: string; urls: string[] } => {
  if (!text) return { cleanedText: text, urls: [] };

  const urls: string[] = [];
  const mdRegex = /!\[[^\]]*\]\(\s*(data:image\/[\d+.A-Za-z-]+;base64,[^\s)]+)\s*\)/g;
  let m: RegExpExecArray | null;

  // Reset regex lastIndex to ensure we start from the beginning
  mdRegex.lastIndex = 0;

  while ((m = mdRegex.exec(text)) !== null) {
    if (m[1]) urls.push(m[1]);
  }

  // Remove all markdown base64 image segments
  const cleanedText = text.replaceAll(mdRegex, '').trim();

  return { cleanedText, urls };
};

// Reads the reasoning slice of a delta across the provider-specific field names
const extractDeltaReasoning = (delta: OpenAI.ChatCompletionChunk.Choice.Delta): any => {
  if ('reasoning_content' in delta) return delta.reasoning_content;
  // Handle Github Copilot's reasoning format
  if ('reasoning_text' in delta) return (delta as any).reasoning_text;
  if ('reasoning' in delta) return delta.reasoning;
  // Handle MiniMax M2 reasoning_details format (array of objects with text field)
  if ('reasoning_details' in delta) {
    const details = delta.reasoning_details;
    if (Array.isArray(details)) {
      return details
        .filter((detail: any) => detail.text)
        .map((detail: any) => detail.text)
        .join('');
    }
    if (typeof details === 'string') {
      return details;
    }
    if (typeof details === 'object' && details !== null && 'text' in details) {
      return details.text;
    }
    // Fallback for unexpected types
    return '';
  }
  // Handle content array format with thinking blocks (e.g. mistral AI Magistral model)
  if ('content' in delta && Array.isArray(delta.content)) {
    return delta.content
      .filter((block: any) => block.type === 'thinking' && Array.isArray(block.thinking))
      .map((block: any) =>
        block.thinking
          .filter((thinkItem: any) => thinkItem.type === 'text' && thinkItem.text)
          .map((thinkItem: any) => thinkItem.text)
          .join(''),
      )
      .join('');
  }
  return null;
};

const createContentFilterStreamError = (
  chunk: OpenAI.ChatCompletionChunk,
  finishReason: string,
  payload?: ChatPayloadForTransformStream,
): ChatMessageError => ({
  body: {
    chunk,
    finishReason,
    model: payload?.model,
    provider: payload?.provider,
  },
  message: 'Provider blocked the response due to content policy.',
  type: AgentRuntimeErrorType.ProviderContentPolicyViolation,
});

const transformOpenAIStream = (
  chunk: OpenAI.ChatCompletionChunk,
  streamContext: StreamContext,
  payload?: ChatPayloadForTransformStream,
): StreamProtocolChunk | StreamProtocolChunk[] => {
  if (streamContext.chunkIndex === undefined) {
    streamContext.chunkIndex = 0;
  } else {
    streamContext.chunkIndex++;
  }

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

  // MiniMax returns business errors (e.g., insufficient balance) in base_resp, but not through FIRST_CHUNK_ERROR_KEY
  // Typical response: { id: '...', choices: null, base_resp: { status_code: 1008, status_msg: 'insufficient balance' }, usage: {...} }
  if ((chunk as any).base_resp && typeof (chunk as any).base_resp.status_code === 'number') {
    const baseResp = (chunk as any).base_resp as {
      message?: string;
      status_code: number;
      status_msg?: string;
    };

    if (baseResp.status_code !== 0) {
      // Map MiniMax error codes to corresponding error types
      let errorType: ILobeAgentRuntimeErrorType = AgentRuntimeErrorType.ProviderBizError;

      switch (baseResp.status_code) {
        // 1004 - Unauthorized / Token mismatch / 2049 - Invalid API Key
        case 1004:
        case 2049: {
          errorType = AgentRuntimeErrorType.InvalidProviderAPIKey;
          break;
        }
        // 1008 - Insufficient balance
        case 1008: {
          errorType = AgentRuntimeErrorType.InsufficientQuota;
          break;
        }
        // 1002 - Request rate limit exceeded / 1041 - Connection limit / 2045 - Request rate growth limit exceeded
        case 1002:
        case 1041:
        case 2045: {
          errorType = AgentRuntimeErrorType.QuotaLimitReached;
          break;
        }
        // 1039 - Token limit
        case 1039: {
          errorType = AgentRuntimeErrorType.ExceededContextWindow;
          break;
        }
      }

      const errorData: ChatMessageError = {
        body: { ...baseResp, provider: 'minimax' },
        message: baseResp.status_msg || baseResp.message || 'MiniMax provider error',
        type: errorType,
      };

      return { data: errorData, id: chunk.id, type: 'error' };
    }
  }

  try {
    // maybe need another structure to add support for multiple choices
    if (!Array.isArray(chunk.choices) || chunk.choices.length === 0) {
      if (chunk.usage) {
        delete streamContext.usageMissingDiagnostics;
        const usage = chunk.usage;
        return { data: convertOpenAIUsage(usage, payload), id: chunk.id, type: 'usage' };
      }

      return { data: chunk, id: chunk.id, type: 'data' };
    }

    let item = chunk.choices[0];

    // A refusal arrives in its own field. Treat it as content so every path below shows it;
    // skip it when content is present, so a provider that mirrors the refusal shows it once.
    if (item?.delta?.refusal && !item.delta.content) {
      item = { ...item, delta: { ...item.delta, content: item.delta.refusal } };
    }

    if (item && typeof item.delta?.tool_calls === 'object' && item.delta.tool_calls?.length > 0) {
      // tools calling
      const tool_calls = item.delta.tool_calls.filter(
        (value) => value.index >= 0 || typeof value.index === 'undefined',
      );

      if (tool_calls.length > 0) {
        // Validate tool calls - function must exist for valid tool calls
        // This ensures proper error handling for malformed chunks
        const hasInvalidToolCall = item.delta.tool_calls.some((tc) => tc.function === null);
        if (hasInvalidToolCall) {
          throw new Error('Invalid tool call: function is null');
        }

        // A provider that batches several tokens into one SSE frame can put the tail of the
        // reasoning and/or the head of the answer in the same delta as the first tool call.
        // Emit them before the tool call in provider order (reasoning -> text -> tool_calls)
        // instead of dropping them. The non-tool part runs through this same transformer so
        // <think> splitting, citations and reasoning field variants behave as in any other
        // frame; finish_reason and usage stay out of it, as they did before for this branch.
        const leadingChunks: StreamProtocolChunk[] = [];
        const reasoning = extractDeltaReasoning(item.delta);
        const content = item.delta.content;
        if (
          (typeof reasoning === 'string' && reasoning) ||
          (typeof content === 'string' && content)
        ) {
          const { tool_calls: _toolCalls, ...deltaWithoutTools } = item.delta;
          const frameIndex = streamContext.chunkIndex;
          // the nested call advances chunkIndex again; keep the frame counted once
          streamContext.chunkIndex = frameIndex - 1;
          const leading = transformOpenAIStream(
            {
              ...chunk,
              choices: [{ ...item, delta: deltaWithoutTools, finish_reason: null }],
              usage: undefined,
            },
            streamContext,
            payload,
          );
          streamContext.chunkIndex = frameIndex;
          leadingChunks.push(...(Array.isArray(leading) ? leading : [leading]));
        }

        const toolCallsChunk = {
          data: item.delta.tool_calls.map((value, mapIndex): StreamToolCallChunkData => {
            // Determine the actual tool index
            const toolIndex = typeof value.index !== 'undefined' ? value.index : mapIndex;

            // Store tool info by index for parallel tool calls (e.g., GPT-5.2).
            // Any chunk carrying an id starts (or re-identifies) the call at this
            // index — including opening deltas whose name is still null/'' (NVIDIA
            // NIM and some OpenAI-compatible proxies send the name in a later
            // delta). Requiring a name here left those indices unmapped, so their
            // id-less argument deltas fell back to the FIRST call's id: every
            // later call in the batch ended with empty arguments.
            if (streamContext && value.id) {
              if (!streamContext.tools) streamContext.tools = {};
              streamContext.tools[toolIndex] = {
                id: value.id,
                index: toolIndex,
                name: value.function?.name || '',
              };
            }

            // Also maintain backward compatibility with single tool context
            if (streamContext && !streamContext.tool && value.id) {
              streamContext.tool = {
                id: value.id!,
                index: toolIndex,
                name: value.function?.name ?? '',
              };
            }

            const baseData: StreamToolCallChunkData = {
              function: {
                arguments: value.function?.arguments ?? '',
                name: value.function?.name ?? null,
              },
              // Priority: explicit id > tools map by index > generated id.
              // Never fall back to another index's id: that merges this delta's
              // arguments into a different call of the same parallel batch.
              id:
                value.id ||
                streamContext?.tools?.[toolIndex]?.id ||
                generateToolCallId(mapIndex, value.function?.name),

              // mistral's tool calling don't have index and function field, it's data like:
              // [{"id":"xbhnmTtY7","function":{"name":"lobe-image-designer____text2image____builtin","arguments":"{\"prompts\": [\"A photo of a small, fluffy dog with a playful expression and wagging tail.\", \"A watercolor painting of a small, energetic dog with a glossy coat and bright eyes.\", \"A vector illustration of a small, adorable dog with a short snout and perky ears.\", \"A drawing of a small, scruffy dog with a mischievous grin and a wagging tail.\"], \"quality\": \"standard\", \"seeds\": [123456, 654321, 111222, 333444], \"size\": \"1024x1024\", \"style\": \"vivid\"}"}}]

              // minimax's tool calling don't have index field, it's data like:
              // [{"id":"call_function_4752059746","type":"function","function":{"name":"lobe-image-designer____text2image____builtin","arguments":"{\"prompts\": [\"一个流浪的地球，背景是浩瀚"}}]

              // so we need to add these default values
              index: toolIndex,
              type: value.type || 'function',
            };

            // OpenRouter returns thoughtSignature in tool_calls for Gemini models (e.g. gemini-3-flash-preview)
            // [{"id":"call_123","type":"function","function":{"name":"get_weather","arguments":"{}"},"thoughtSignature":"abc123"}]
            if (hasThoughtSignature(value)) {
              baseData.thoughtSignature = serializeScopedSignature(
                value.thoughtSignature,
                payload?.thoughtSignatureScope,
                'thought_signature',
              );
            }

            return baseData;
          }),
          id: chunk.id,
          type: 'tool_calls',
        } as StreamProtocolToolCallChunk;

        return leadingChunks.length > 0 ? [...leadingChunks, toolCallsChunk] : toolCallsChunk;
      }
    }

    // Handle image preview chunks (e.g. Gemini 2.5 flash image preview)
    // Example shape:
    // choices[0].delta.images = [{ type: 'image_url', image_url: { url: 'data:image/png;base64,...' }, index: 0 }]
    if (
      (item as any).delta &&
      Array.isArray((item as any).delta.images) &&
      (item as any).delta.images.length > 0
    ) {
      const images = (item as any).delta.images as any[];

      return images
        .map((img) => {
          // support multiple possible shapes for the url
          const url =
            img?.image_url?.url ||
            img?.image_url?.image_url?.url ||
            img?.url ||
            (typeof img === 'string' ? img : undefined);

          if (!url) return null;

          return {
            data: url,
            id: chunk.id,
            type: 'base64_image',
          } as StreamProtocolChunk;
        })
        .filter(Boolean) as StreamProtocolChunk[];
    }

    // Handle finish reason
    if (item.finish_reason) {
      if (isErrorCausedByContentFilter(item)) {
        return {
          data: createContentFilterStreamError(chunk, item.finish_reason, payload),
          id: chunk.id,
          type: 'error',
        };
      }

      const usageChunk: StreamProtocolChunk | undefined = chunk.usage
        ? { data: convertOpenAIUsage(chunk.usage, payload), id: chunk.id, type: 'usage' }
        : undefined;
      const appendUsageChunk = (
        protocolChunk: StreamProtocolChunk | StreamProtocolChunk[],
      ): StreamProtocolChunk | StreamProtocolChunk[] => {
        if (!usageChunk) return protocolChunk;

        delete streamContext.usageMissingDiagnostics;
        return Array.isArray(protocolChunk)
          ? [...protocolChunk, usageChunk]
          : [protocolChunk, usageChunk];
      };

      if (!usageChunk) {
        streamContext.usageMissingDiagnostics = {
          apiMode: 'chat_completions',
          chunkIndex: streamContext.chunkIndex,
          finishReason: item.finish_reason,
          hasUsageMetadata: false,
          includeUsageRequested: payload?.includeUsageRequested,
          model: payload?.model,
          provider: payload?.provider,
          responseId: chunk.id,
          source: 'openai_chat_completions',
          terminalEventType: 'chat.completion.chunk',
        };
      }

      // one-api's streaming interface can have both finish_reason and content
      //  {"id":"demo","model":"deepl-en","choices":[{"index":0,"delta":{"role":"assistant","content":"Introduce yourself."},"finish_reason":"stop"}]}
      if (typeof item.delta?.content === 'string' && !!item.delta.content) {
        // MiniMax built-in search returns citation sources in the first tool stream content, needs to be ignored
        // {"id":"0483748a25071c611e2f48d2982fbe96","choices":[{"finish_reason":"stop","index":0,"delta":{"content":"[{\"no\":1,\"url\":\"https://www.xiaohongshu.com/discovery/item/66d8de3c000000001f01e752\",\"title\":\"郑钦文为国而战，没有理由不坚持🏅\",\"content\":\"·2024年08月03日\\n中国队选手郑钦文夺得巴黎奥运会网球女单比赛金牌（巴黎奥运第16金）\\n#巴黎奥运会[话题]# #郑钦文[话题]# #人物素材积累[话题]# #作文素材积累[话题]# #申论素材[话题]#\",\"web_icon\":\"https://www.xiaohongshu.com/favicon.ico\"}]","role":"tool","tool_call_id":"call_function_6696730535"}}],"created":1748255114,"model":"abab6.5s-chat","object":"chat.completion.chunk","usage":{"total_tokens":0,"total_characters":0},"input_sensitive":false,"output_sensitive":false,"input_sensitive_type":0,"output_sensitive_type":0,"output_sensitive_int":0}
        if (typeof item.delta?.role === 'string' && item.delta.role === 'tool') {
          return appendUsageChunk({ data: null, id: chunk.id, type: 'text' });
        }

        const text = item.delta.content as string;
        const { urls: images, cleanedText: cleaned } = processMarkdownBase64Images(text);
        if (images.length > 0) {
          const arr: StreamProtocolChunk[] = [];
          if (cleaned) arr.push({ data: cleaned, id: chunk.id, type: 'text' });
          arr.push(
            ...images.map((url: string) => ({
              data: url,
              id: chunk.id,
              type: 'base64_image' as const,
            })),
          );
          return appendUsageChunk(arr);
        }

        return appendUsageChunk({ data: text, id: chunk.id, type: 'text' });
      }

      // OpenAI Search Preview model returns citation sources
      // {"id":"chatcmpl-18037d13-243c-4941-8b05-9530b352cf17","object":"chat.completion.chunk","created":1748351805,"model":"gpt-4o-mini-search-preview-2025-03-11","choices":[{"index":0,"delta":{"annotations":[{"type":"url_citation","url_citation":{"url":"https://zh.wikipedia.org/wiki/%E4%B8%8A%E6%B5%B7%E4%B9%90%E9%AB%98%E4%B9%90%E5%9B%AD?utm_source=openai","title":"上海乐高乐园","start_index":75,"end_index":199}}]},"finish_reason":"stop"}],"service_tier":"default"}
      if ((item as any).delta?.annotations && (item as any).delta.annotations.length > 0) {
        const citations = (item as any).delta.annotations;

        return appendUsageChunk([
          {
            data: {
              citations: filterValidCitations(
                citations.map(
                  (item: any) =>
                    ({
                      title: item.url_citation?.title,
                      url: item.url_citation?.url,
                    }) as ChatCitationItem,
                ),
              ),
            },
            id: chunk.id,
            type: 'grounding',
          },
        ]);
      }

      // MiniMax built-in search returns 4 objects in the message array of the last stream, with the last one being annotations
      // {"id":"0483bf14ba55225a66de2342a21b4003","choices":[{"finish_reason":"tool_calls","index":0,"messages":[{"content":"","role":"user","reasoning_content":""},{"content":"","role":"assistant","tool_calls":[{"id":"call_function_0872338692","type":"web_search","function":{"name":"get_search_result","arguments":"{\"query_tag\":[\"天气\"],\"query_list\":[\"上海 2025年5月26日 天气\"]}"}}],"reasoning_content":""},{"content":"","role":"tool","tool_call_id":"call_function_0872338692","reasoning_content":""},{"content":"","role":"assistant","name":"海螺AI","annotations":[{"text":"【5†source】","url":"https://mtianqi.eastday.com/tianqi/shanghai/20250526.html","quote":"上海天气预报提供上海2025年05月26日天气"}],"audio_content":"","reasoning_content":""}]}],"created":1748274196,"model":"MiniMax-Text-01","object":"chat.completion","usage":{"total_tokens":13110,"total_characters":0,"prompt_tokens":12938,"completion_tokens":172},"base_resp":{"status_code":0,"status_msg":"Invalid parameters detected, json: unknown field \"user\""}}
      if ((item as any).messages && (item as any).messages.length > 0) {
        const citations = (item as any).messages.at(-1).annotations;

        return appendUsageChunk([
          {
            data: {
              citations: filterValidCitations(
                citations.map(
                  (item: any) =>
                    ({
                      title: item.url,
                      url: item.url,
                    }) as ChatCitationItem,
                ),
              ),
            },
            id: chunk.id,
            type: 'grounding',
          },
        ]);
      }

      if (usageChunk) {
        delete streamContext.usageMissingDiagnostics;
        return usageChunk;
      }

      // xAI Live Search feature returns citation sources
      // {"id":"8721eebb-6465-4c47-ba2e-8e2ec0f97055","object":"chat.completion.chunk","created":1747809109,"model":"grok-3","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":"stop"}],"system_fingerprint":"fp_1affcf9872","citations":["https://world.huanqiu.com/"]}
      if ((chunk as any).citations) {
        const citations = (chunk as any).citations;

        return [
          {
            data: {
              citations: filterValidCitations(
                citations.map(
                  (item: any) =>
                    ({
                      title: item,
                      url: item,
                    }) as ChatCitationItem,
                ),
              ),
            },
            id: chunk.id,
            type: 'grounding',
          },
        ];
      }

      return { data: item.finish_reason, id: chunk.id, type: 'stop' };
    }

    // XiaomiMiMo will return full annotations in the first chunk
    // {"id":"65b10aeecba14877b4cd282d4e32f203","object":"chat.completion.chunk","created":1773907177,"model":"mimo-v2-omni","choices":[{"index":0,"delta":{"annotations":[{"site_name":"biz.finance.sina.com.cn","summary":"(ZNH) · 格隆汇 APP | 2026 年 03 月 19 日 11:09 港股异动丨航空股跌势不止成本压力巨大国内航司集体上调燃油附加费 · 每日经济新闻 | 2026 年 03 月 19 日 09:55 港股航空股再度走低南方 ...","title":"南方航空相关新闻_美股 - 新浪财经","type":"url_citation","url":"https://biz.finance.sina.com.cn/usstock/usstock_news.php?symbol=ZNH"}],"role":"assistant","content":""}}],"usage":{"web_search_usage":{"tool_usage":5,"page_usage":20}}}
    if (
      streamContext.chunkIndex === 0 &&
      (item as any).delta &&
      Array.isArray((item as any).delta.annotations) &&
      (item as any).delta.annotations.length > 0
    ) {
      const citations = (item as any).delta.annotations;

      return [
        {
          data: {
            citations: filterValidCitations(
              citations.map(
                (item: any) =>
                  ({
                    title: item.title,
                    url: item.url,
                  }) as ChatCitationItem,
              ),
            ),
          },
          id: chunk.id,
          type: 'grounding',
        },
      ];
    }

    if (item.delta) {
      let reasoning_content = extractDeltaReasoning(item.delta);

      let content = 'content' in item.delta ? item.delta.content : null;

      // DeepSeek reasoner will put thinking in the reasoning_content field
      // litellm and not set content = null when processing reasoning content
      // en: siliconflow and aliyun bailian has encountered a situation where both content and reasoning_content are present, so need to handle it
      // refs: https://github.com/lobehub/lobe-chat/issues/5681 (siliconflow)
      // refs: https://github.com/lobehub/lobe-chat/issues/5956 (aliyun bailian)
      if (typeof content === 'string' && typeof reasoning_content === 'string') {
        if (content === '' && reasoning_content === '') {
          content = null;
        } else if (reasoning_content === '') {
          reasoning_content = null;
        }
      }

      // A provider that batches several tokens into one SSE frame can put the tail of the
      // reasoning and the head of the answer in the SAME delta. Returning only the reasoning
      // chunk there silently drops that first slice of the answer, so the user sees a reply
      // that starts mid-sentence (or without the opening the system prompt asked for).
      // Carry the reasoning along instead and let the content branch below run as usual.
      const carriedReasoning: StreamProtocolChunk[] = [];

      if (typeof reasoning_content === 'string') {
        const reasoningChunk: StreamProtocolChunk = {
          data: reasoning_content,
          id: chunk.id,
          type: 'reasoning',
        };

        if (typeof content !== 'string' || content === '') return reasoningChunk;

        carriedReasoning.push(reasoningChunk);
      }

      // Prepends the deferred reasoning chunk (when there is one) to whatever the content
      // branch resolved to, preserving the reasoning -> text order within the frame.
      const withCarriedReasoning = (
        result: StreamProtocolChunk | StreamProtocolChunk[],
      ): StreamProtocolChunk | StreamProtocolChunk[] =>
        carriedReasoning.length === 0
          ? result
          : [...carriedReasoning, ...(Array.isArray(result) ? result : [result])];

      if (typeof content === 'string') {
        // If content is an empty string but chunk has usage, prioritize returning usage (e.g., Gemini image-preview eventually returns usage in a separate chunk)
        if (content === '' && chunk.usage) {
          delete streamContext.usageMissingDiagnostics;
          const usage = chunk.usage;
          return { data: convertOpenAIUsage(usage, payload), id: chunk.id, type: 'usage' };
        }

        // Handle special case with </think> tag: need to split content
        if (content.includes('</think>')) {
          const parts = content.split('</think>');
          const beforeThink = parts[0].replaceAll('<think>', ''); // Remove possible <think> tag
          const afterThink = parts.slice(1).join('</think>'); // Handle case with multiple </think> tags

          const results: StreamProtocolChunk[] = [];

          // Content before </think> (if any) as reasoning
          if (beforeThink) {
            results.push({
              data: beforeThink,
              id: chunk.id,
              type: 'reasoning',
            });
          }

          // Update state: thinking mode has ended
          streamContext.thinkingInContent = false;

          // Content after </think> (if any) as text
          if (afterThink) {
            results.push({
              data: afterThink,
              id: chunk.id,
              type: 'text',
            });
          }

          return withCarriedReasoning(
            results.length > 0 ? results : { data: '', id: chunk.id, type: 'text' },
          );
        }

        // Remove <think> tag (no need to split, as content after <think> tag is all reasoning)
        const thinkingContent = content.replaceAll(/<\/?think>/g, '');

        // Check if there's a <think> tag, update thinkingInContent state
        if (content.includes('<think>')) {
          streamContext.thinkingInContent = true;
        }

        // Check if there's citation content, update returnedCitation state
        if (!streamContext?.returnedCitation) {
          const citations =
            // in Perplexity api, the citation is in every chunk, but we only need to return it once
            ('citations' in chunk && chunk.citations) ||
            // in Hunyuan api, the citation is in every chunk
            ('search_info' in chunk && (chunk.search_info as any)?.search_results) ||
            // in Wenxin api, the citation is in the first and last chunk
            ('search_results' in chunk && chunk.search_results) ||
            // in Zhipu api, the citation is in the first chunk
            ('web_search' in chunk && chunk.web_search);

          if (citations) {
            streamContext.returnedCitation = true;

            const baseChunks: StreamProtocolChunk[] = [
              {
                data: {
                  // Zhipu built-in search tool sometimes returns empty link causing crashes
                  citations: filterValidCitations(
                    (citations as any[]).map((item) => ({
                      title: typeof item === 'string' ? item : item.title,
                      url: typeof item === 'string' ? item : item.url || item.link,
                    })),
                  ),
                },
                id: chunk.id,
                type: 'grounding',
              },
              {
                data: thinkingContent,
                id: chunk.id,
                type: streamContext?.thinkingInContent ? 'reasoning' : 'text',
              },
            ];
            return withCarriedReasoning(baseChunks);
          }
        }

        // In non-thinking mode, additionally parse base64 images in markdown, output in order: text -> base64_image
        if (!streamContext?.thinkingInContent) {
          const { urls, cleanedText: cleaned } = processMarkdownBase64Images(thinkingContent);
          if (urls.length > 0) {
            const arr: StreamProtocolChunk[] = [];
            if (cleaned) arr.push({ data: cleaned, id: chunk.id, type: 'text' });
            arr.push(
              ...urls.map((url: string) => ({
                data: url,
                id: chunk.id,
                type: 'base64_image' as const,
              })),
            );
            return withCarriedReasoning(arr);
          }
        }

        // Determine return type based on current thinking mode
        return withCarriedReasoning({
          data: thinkingContent,
          id: chunk.id,
          type: streamContext?.thinkingInContent ? 'reasoning' : 'text',
        });
      }
    }

    // No content case
    if (item.delta && item.delta.content === null) {
      return { data: item.delta, id: chunk.id, type: 'data' };
    }

    // In litellm responses, there are cases where delta is empty but usage exists
    if (chunk.usage) {
      delete streamContext.usageMissingDiagnostics;
      const usage = chunk.usage;
      return { data: convertOpenAIUsage(usage, payload), id: chunk.id, type: 'usage' };
    }

    // In other cases, return delta and index
    return {
      data: { delta: item.delta, id: chunk.id, index: item.index },
      id: chunk.id,
      type: 'data',
    };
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

    return { data: errorData, id: chunk.id, type: 'error' };
  }
};

export interface OpenAIStreamOptions {
  bizErrorTypeTransformer?: (error: {
    message: string;
    name: string;
  }) => ILobeAgentRuntimeErrorType | undefined;
  callbacks?: ChatStreamCallbacks;
  enableStreaming?: boolean; // Choose TPS calculation method (pass false for non-streaming)
  inputStartAt?: number;
  payload?: ChatPayloadForTransformStream;
}

export const OpenAIStream = (
  stream: Stream<OpenAI.ChatCompletionChunk> | ReadableStream,
  {
    callbacks,
    bizErrorTypeTransformer,
    payload,
    inputStartAt,
    enableStreaming = true,
  }: OpenAIStreamOptions = {},
) => {
  const streamStack: StreamContext = {
    id: '',
  };

  const transformWithProvider = (
    chunk: OpenAI.ChatCompletionChunk,
    streamContext: StreamContext,
  ) => {
    recordProviderReportedCost(streamStack, chunk);
    return transformOpenAIStream(chunk, streamContext, payload);
  };

  const readableStream =
    stream instanceof ReadableStream
      ? stream
      : convertIterableToStream(stream, { model: payload?.model, provider: payload?.provider });

  return (
    readableStream
      // 1. handle the first error if exist
      // provider like huggingface or minimax will return error in the stream,
      // so in the first Transformer, we need to handle the error
      .pipeThrough(
        fuseStages<any, Uint8Array>([
          firstErrorStage(bizErrorTypeTransformer, payload?.provider),
          tokenSpeedStage(transformWithProvider, {
            enableStreaming,
            inputStartAt,
            streamStack,
          }),
          modelEventStage((c) => c, streamStack),
          eventCallbacksStage(callbacks, { streamStack }),
          sseEncoderStage(),
        ]),
      )
  );
};
