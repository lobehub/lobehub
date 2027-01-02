import type {
  ModelPerformance,
  ModelReasoning,
  ModelTokensUsage,
  ModelUsage,
  ResolveToolActivationContext,
  ToolActivationPlan,
} from '@lobechat/types';
import type OpenAI from 'openai';

import type { ComputeChatCostOptions } from '../core/usageConverters/utils/computeChatCost';
import type { ModelPricingContext } from './pricing';
import type { ModelRuntimeDiagnostics } from './providerDiagnostics';
import type { DiscardedChatAttempt, RouteAttemptIdentity } from './routeAttempt';
import type { MessageToolCall, MessageToolCallChunk } from './toolsCalling';

export type LLMRoleType = 'user' | 'system' | 'assistant' | 'function' | 'tool';

export type ChatResponseFormat =
  | { type: 'json_object' }
  | {
      json_schema: {
        name: string;
        schema: Record<string, any>;
        strict?: boolean;
      };
      type: 'json_schema';
    };

interface UserMessageContentPartThinking {
  signature: string;
  thinking: string;
  type: 'thinking';
}
interface UserMessageContentPartRedactedThinking {
  data: string;
  type: 'redacted_thinking';
}
interface UserMessageContentPartText {
  text: string;
  type: 'text';
}

interface UserMessageContentPartImage {
  image_url: {
    detail?: 'auto' | 'low' | 'high';
    url: string;
  };
  type: 'image_url';
}

interface UserMessageContentPartVideo {
  type: 'video_url';
  video_url: { url: string };
}
interface UserMessageContentPartAudio {
  audio_url: {
    codec?: string;
    durationMs?: number;
    mimeType?: string;
    url: string;
  };
  type: 'audio_url';
}

export type UserMessageContentPart =
  | UserMessageContentPartText
  | UserMessageContentPartImage
  | UserMessageContentPartVideo
  | UserMessageContentPartAudio
  | UserMessageContentPartThinking
  | UserMessageContentPartRedactedThinking;

export interface OpenAIChatMessage {
  content: string | UserMessageContentPart[];
  model?: string;
  name?: string;
  provider?: string;
  reasoning?: ModelReasoning;
  reasoning_content?: string;
  /** Native tool output parts, including images and files, for Responses replay. */
  responsesOutput?: OpenAI.Responses.ResponseCustomToolCallOutput['output'];
  /** Tools introduced at this position in a Responses conversation. */
  responsesTools?: OpenAI.Responses.Tool[];
  role: LLMRoleType;
  tool_call_id?: string;
  tool_calls?: MessageToolCall[];
  toolActivationPlan?: ToolActivationPlan;
  /**
   * Function names that first became callable at this message, e.g. the result of a
   * mid-conversation tool activation. Their definitions stay in `ChatStreamPayload.tools`.
   *
   * A transport that can declare tools inside the conversation moves these definitions
   * out of the top-level tool list and anchors them here, so activating a tool does not
   * rewrite the request prefix (and the prompt cache with it). Every other transport
   * ignores the field and sends the full top-level list.
   */
  toolsAdded?: string[];
}

/**
 * @title Chat Stream Payload
 */
export type ChatToolChoice =
  'auto' | 'none' | 'required' | { function: { name: string }; type: 'function' };

export interface ChatStreamPayload {
  apiMode?: 'chatCompletion' | 'responses';
  /** Override automatic prompt-cache lifetime selection on supported Claude routes. */
  contextCachingTTL?: '5m' | '1h';
  /**
   * @title Provider deployment name
   */
  deploymentName?: string;
  /**
   * Ask Claude to drop replayed thinking blocks that fail its prefix check instead of
   * returning a 400. Read by the Anthropic Messages and Bedrock Claude paths only.
   */
  dropMismatchedThinking?: boolean;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /**
   * Enable context caching
   */
  enabledContextCaching?: boolean;
  /**
   * Whether to enable search
   */
  enabledSearch?: boolean;
  /**
   * @title Penalty coefficient for reducing repetitiveness in generated text
   * @default 0
   */
  frequency_penalty?: number;
  /**
   * @title Image aspect ratio for image generation
   */
  imageAspectRatio?: string;
  /**
   * @title Image resolution for image generation (e.g., '512', '1K', '2K', '4K', '8K')
   */
  imageResolution?: '512' | '1K' | '2K' | '4K' | '8K';
  logprobs?: boolean;
  /**
   * @title Maximum length of generated text
   */
  max_tokens?: number;
  /**
   * @title List of chat messages
   */
  messages: OpenAIChatMessage[];
  /**
   * @title Custom text chunks for mock response
   */
  mockChunks?: string[];
  /**
   * @title Delay in milliseconds between mock chunks
   * @default 50
   */
  mockDelayMs?: number;
  /**
   * @title Enable mock response for benchmark testing
   * @description When true, returns a simulated SSE stream without calling real LLM API
   */
  mockResponse?: boolean;
  /**
   * @title Model name
   */
  model: string;
  /**
   * @title Number of text responses to return
   */
  n?: number;
  /**
   * @title Penalty coefficient for reducing topic variation in generated text
   * @default 0
   */
  presence_penalty?: number;
  preserveThinking?: boolean;
  provider?: string;
  reasoning?: {
    effort?: string;
    mode?: 'standard' | 'pro';
    summary?: string;
  };
  reasoning_effort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  response_format?: ChatResponseFormat;
  responseMode?: 'stream' | 'json';
  /** Native Responses tools, including namespaces and free-form custom tools. */
  responsesTools?: OpenAI.Responses.Tool[];
  /**
   * @title Whether to enable streaming requests
   * @default true
   */
  stream?: boolean;
  /**
   * @title Randomness measure for generated text, controls creativity and diversity
   * @default 1
   */
  temperature?: number;
  text?: {
    verbosity?: 'low' | 'medium' | 'high';
  };
  /**
   * use for Claude and Gemini
   */
  thinking?: {
    budget_tokens?: number;
    /**
     * Controls whether the summarized reasoning text is returned. Defaults to `omitted` on
     * Claude Fable 5 / Opus 5 / Sonnet 5 / Opus 4.8 / Opus 4.7, where thinking blocks then
     * arrive with an empty `thinking` field and no `thinking_delta` events while streaming.
     * Invalid together with `type: 'disabled'`.
     * @see https://platform.claude.com/docs/en/build-with-claude/thinking#controlling-thinking-display
     */
    display?: 'omitted' | 'summarized';
    type?: 'enabled' | 'disabled' | 'adaptive';
  };
  thinkingBudget?: number;
  /**
   * Thinking level for Gemini models (e.g., gemini-3.0-pro)
   */
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
  tool_choice?: ChatToolChoice;
  tools?: ChatCompletionTool[];
  /**
   * @title Controls the highest probability single token in generated text
   * @default 1
   */
  top_logprobs?: number;
  top_p?: number;
  truncation?: 'auto' | 'disabled';
  /**
   * @title Gemini URL context fetching tool toggle
   */
  urlContext?: boolean;
  verbosity?: 'low' | 'medium' | 'high';
}

export interface ChatMethodOptions {
  callback?: ChatStreamCallbacks;
  /**
   * Request-scoped provider-boundary evidence retained by the caller.
   * Keep this separate from metadata because routing hooks may retain metadata
   * after the provider returns, while diagnostics can contain a large payload.
   */
  diagnostics?: ModelRuntimeDiagnostics;
  /** Evaluated only by a route supporting transcript-anchored tool definitions. */
  getToolActivationContext?: ResolveToolActivationContext;
  /**
   * response headers
   */
  headers?: Record<string, any>;
  /** Metadata passed to hooks (billing, tracing, etc.) */
  metadata?: Record<string, unknown>;
  /**
   * Called for what the provider sends, for a caller that gives up on a silent one. It tells
   * also of what never shows in the response stream: comments, a `ping`, events without output.
   */
  onProviderEvent?: () => void;
  /** Request-scoped pricing context for model-bank pricing lookups. */
  pricingContext?: ModelPricingContext;
  /**
   * send the request to the ai api endpoint
   */
  requestHeaders?: Record<string, any>;
  /**
   * How long, in milliseconds, one request may wait for its response, instead of a shorter
   * default of the runtime. For a caller that gives up on a silent provider itself.
   */
  requestTimeout?: number;
  signal?: AbortSignal;
  /** Context edits for a Responses transport that supports inline tool declarations. */
  toolActivationPlan?: ToolActivationPlan;
  /**
   * userId for the chat completion
   */
  user?: string;
}

export interface ChatCompletionFunctions {
  /**
   * The description of what the function does.
   * @type {string}
   * @memberof ChatCompletionFunctions
   */
  description?: string;
  /**
   * The name of the function to be called. Must be a-z, A-Z, 0-9, or contain underscores and dashes, with a maximum length of 64.
   * @type {string}
   * @memberof ChatCompletionFunctions
   */
  name: string;
  /**
   * The parameters the functions accepts, described as a JSON Schema object. See the [guide](/docs/guides/gpt/function-calling) for examples, and the [JSON Schema reference](https://json-schema.org/understanding-json-schema/) for documentation about the format.
   * @type {{ [key: string]: any }}
   * @memberof ChatCompletionFunctions
   */
  parameters?: {
    [key: string]: any;
  };
}

export interface ChatCompletionTool {
  function: ChatCompletionFunctions;

  /**
   * The type of the tool. Currently, only `function` is supported.
   */
  type: 'function';
}

export interface ProviderSafetyRating {
  blocked?: boolean;
  category: string;
  probability?: string;
  probabilityScore?: number;
  severity?: string;
  severityScore?: number;
}

export interface OnFinishData {
  error?: any;
  /**
   * The terminal finishReason emitted by the provider in the `stop` SSE chunk
   * (e.g. Google: STOP / SAFETY / RECITATION / MAX_TOKENS; OpenAI: stop / length;
   * Anthropic: end_turn / max_tokens / tool_use). Used to detect "soft interrupts"
   * where the provider returns empty content with a non-normal finishReason.
   */
  finishReason?: string;
  grounding?: any;
  /** Options used to price `usage.cost` (e.g. cache TTL lookups), so hooks can reprice the same usage. */
  pricingOptions?: ComputeChatCostOptions;
  /**
   * USD charge reported by the upstream provider (OpenRouter, Vercel AI Gateway). Server-side
   * only: unlike `usage`, it is never streamed to clients or persisted on messages.
   */
  providerReportedCost?: number;
  reasoning?: ModelReasoning;
  /** Stable identities and terminal outcome for the provider attempt producing this result. */
  routeAttempt?: RouteAttemptIdentity & {
    outcome?: 'completed' | 'empty' | 'interrupted' | 'cancelled' | 'failed';
  };
  /**
   * Content safety ratings reported by the upstream provider (e.g. Google Gemini `safetyRatings`).
   * Server-side only: never streamed to clients or persisted on messages.
   */
  safetyRatings?: ProviderSafetyRating[];
  speed?: ModelPerformance;
  text: string;
  thinking?: string;
  toolsCalling?: MessageToolCall[];
  usage?: ModelUsage;
  usageMissingDiagnostics?: UsageMissingDiagnostics;
}

export interface UsageMissingDiagnostics {
  apiMode?: 'chat_completions' | 'messages' | 'responses';
  chunkIndex?: number;
  finishReason?: string | null;
  hasUsageMetadata: boolean;
  includeUsageRequested?: boolean;
  model?: string;
  provider?: string;
  responseId?: string;
  source:
    'anthropic_messages' | 'google_generative_ai' | 'openai_chat_completions' | 'openai_responses';
  terminalEventType: string;
  terminalStatus?: string;
}

/**
 * Base64 image data from model output
 */
export interface Base64ImageData {
  /** Base64 encoded image data (with or without data URI prefix) */
  data: string;
  /** Unique identifier for the image */
  id: string;
}

/**
 * Content part data for multimodal output
 */
export interface ContentPartData {
  /** Text content or base64 image data */
  content: string;
  /** Image MIME type (for image parts) */
  mimeType?: string;
  /** Part type: text or image */
  partType: 'text' | 'image';
  /** Optional signature for reasoning verification (Google Gemini feature) */
  thoughtSignature?: string;
}

export interface ChatStreamCallbacks {
  /**
   * `onAttemptDiscarded`: Called by RouterRuntime when it replaces an uncommitted empty or
   * interrupted attempt with a retry or fallback. That attempt's other callbacks never run.
   */
  onAttemptDiscarded?: (attempt: DiscardedChatAttempt) => Promise<void> | void;
  /**
   * `onBase64Image`: Called when a base64 image is received from the model.
   * Used for models that generate images (e.g., GPT-4 with DALL-E, Gemini with image output)
   */
  onBase64Image?: (data: {
    /** The newly received image */
    image: Base64ImageData;
    /** All images received so far */
    images: Base64ImageData[];
  }) => Promise<void> | void;
  onCompletion?: (data: OnFinishData) => Promise<void> | void;
  /**
   * `onContentPart`: Called for each content part in multimodal output.
   * Used for models that return structured content with mixed text and images.
   */
  onContentPart?: (data: ContentPartData) => Promise<void> | void;
  /** `onError`: Called when a stream error event is received from the provider. */
  onError?: (error: any) => Promise<void> | void;
  /**
   * `onFinal`: Called once when the stream is closed with the final completion message.
   **/
  onFinal?: (data: OnFinishData) => Promise<void> | void;
  onGrounding?: (grounding: any) => Promise<void> | void;
  /**
   * `onReasoningPart`: Called for each reasoning/thinking part in multimodal output.
   * Used for models that return structured reasoning with mixed text and images.
   */
  onReasoningPart?: (data: ContentPartData) => Promise<void> | void;
  /** `onStart`: Called once when the stream is initialized. */
  onStart?: () => Promise<void> | void;
  /** `onText`: Called for each text chunk. */
  onText?: (content: string) => Promise<void> | void;
  onThinking?: (content: string) => Promise<void> | void;
  onToolsCalling?: (data: {
    chunk: MessageToolCallChunk[];
    /**
     * full tools calling array
     */
    toolsCalling: MessageToolCall[];
  }) => Promise<void> | void;
  onUsage?: (usage: ModelTokensUsage) => Promise<void> | void;
}
