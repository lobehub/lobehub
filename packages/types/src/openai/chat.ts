import type { LLMRoleType } from '../llm';
import type { MessageToolCall, ModelReasoning } from '../message';
import type { OpenAIFunctionCall } from './functionCall';

/** A request-local projection of tool discoveries onto their original conversation positions. */
export interface ToolActivationContext {
  additions: {
    afterToolCallId: string;
    instructions: string;
    names: string[];
    definitionRevisions?: Record<string, string>;
  }[];
  /** Leading system prompt before mid-operation tool instructions were added. */
  system?: { current: string; initial: string };
}

export type ResolveToolActivationContext = () => Promise<ToolActivationContext | undefined>;

export type ChatResponseFormat =
  | { type: 'json_object' }
  | {
      json_schema: {
        /**
         * Schema identifier required by OpenAI.
         */
        name: string;
        /**
         * JSON schema definition used for validation.
         */
        schema: Record<string, any>;
        /**
         * Enforce strict schema validation when true.
         */
        strict?: boolean;
      };
      type: 'json_schema';
    };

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
  | UserMessageContentPartAudio;

/** Optional prompt edits prepared from the final, paired conversation. The Responses
 * runtime applies them only when the same request can declare all their tools inline. */
export interface ToolActivationPlan {
  results: {
    callId: string;
    content: string;
    toolNames: string[];
    definitionRevisions?: Record<string, string>;
  }[];
  system?: { original: string; replacement: string; start: number };
}

export interface OpenAIChatMessage {
  /**
   * @title Content
   * @description Message content
   */
  content: string | UserMessageContentPart[];

  /**
   * @deprecated
   */
  function_call?: OpenAIFunctionCall;
  model?: string;
  name?: string;
  provider?: string;
  reasoning?: ModelReasoning;
  reasoning_content?: string;
  /**
   * Role
   * @description Role of the message sender
   */
  role: LLMRoleType;
  tool_call_id?: string;
  tool_calls?: MessageToolCall[];
  toolActivationPlan?: ToolActivationPlan;
}

/**
 * @title Chat Stream Payload
 */
export interface ChatStreamPayload {
  /** Explicit prompt cache lifetime for Anthropic or Bedrock. */
  contextCachingTTL?: '5m' | '1h';
  /**
   * Provider deployment name
   */
  deploymentName?: string;
  dropMismatchedThinking?: boolean;
  /**
   * Whether search is enabled
   */
  enabledSearch?: boolean;
  /**
   * @title Penalty coefficient in generated text to reduce repetitiveness
   * @default 0
   */
  frequency_penalty?: number;
  /**
   * @title Maximum length of generated text
   */
  max_tokens?: number;
  /**
   * @title List of chat messages
   */
  messages: OpenAIChatMessage[];
  /**
   * @title Model name
   */
  model: string;
  /**
   * @title Number of texts to return
   */
  n?: number;
  /**
   * @title Penalty coefficient in generated text to reduce topic changes
   * @default 0
   */
  presence_penalty?: number;
  preserveThinking?: boolean;
  /**
   * @default openai
   */
  provider?: string;
  /**
   * Responses API reasoning configuration.
   */
  reasoning?: {
    effort?: string;
    mode?: 'standard' | 'pro';
    summary?: string;
  };
  response_format?: ChatResponseFormat;
  responseMode?: 'stream' | 'json';
  /**
   * @title Whether to enable streaming requests
   * @default true
   */
  stream?: boolean;
  /**
   * @title Randomness measure for generated text, used to control creativity and diversity
   * @default 1
   */
  temperature: number;
  tool_choice?: 'auto' | 'none' | 'required' | { function: { name: string }; type: 'function' };
  tools?: ChatCompletionTool[];
  /**
   * @title Controls the single token with highest probability in generated text
   * @default 1
   */
  top_p?: number;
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
