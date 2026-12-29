import type {
  ChatImageItem,
  ChatToolPayload,
  GroundingSearch,
  MessagePromptCache,
  MessageToolCall,
  ModelFallback,
  ModelPerformance,
  ModelReasoning,
  ModelUsage,
  OpenAIChatMessage,
} from '@lobechat/types';

import type { AgentEvent, AgentState, CallLLMPayload } from '../types';
import type { ClassifiedLLMError } from '../utils';
import type { ContextBuildOutput } from './context';

export interface LLMStreamPayload {
  [key: string]: unknown;
  messages: OpenAIChatMessage[] | CallLLMPayload['messages'];
  model: string;
  provider: string;
  stream?: boolean;
  tools?: CallLLMPayload['tools'];
}

/**
 * Aggregated result for lightweight stream consumers such as context
 * compression. Full `call_llm` execution uses {@link LLMAttemptOutput}.
 */
export interface LLMStreamResult {
  [key: string]: unknown;
  content: string;
  reasoning?: string;
  usage?: ModelUsage;
}

/**
 * A lightweight completion on top of a built `call_llm` context. The host sends
 * the context exactly as its attempts would (same messages, tools, tool choice,
 * and model parameters) with `appendMessages` after it, so the provider can
 * reuse the cached request prefix.
 */
export interface LLMContextStreamInput {
  /** Messages appended after the context's own; the cached prefix ends where they start. */
  appendMessages: OpenAIChatMessage[];
  context: ContextBuildOutput;
  model: string;
  provider: string;
  state: AgentState;
}

export interface LLMStreamHandlers {
  onChunk?: (chunk: unknown) => void;
  onError?: (error: unknown) => void;
  onFinish?: (result: LLMStreamResult) => void;
  onText?: (text: string) => void;
}

export type LLMAttemptContentPart =
  { image: string; type: 'image' } | { text: string; type: 'text' };

export interface LLMAttemptOutput {
  answerSalvagedFromReasoning: boolean;
  content: string;
  contentParts: LLMAttemptContentPart[];
  /**
   * Where the model request actually ran. Absent means the host itself (the
   * server); `client` means the host relayed this attempt to the user's device
   * and only received its output, so the platform neither paid for nor billed it.
   */
  executionSite?: 'client';
  finishReason?: string;
  grounding: GroundingSearch | null;
  hasContentImages: boolean;
  hasReasoningImages: boolean;
  imageList: ChatImageItem[];
  observationId?: string;
  /**
   * Prompt-cache lifetime the request asked the provider for, persisted on the
   * assistant message as `metadata.promptCache`. Absent when the request did not
   * ask for caching.
   */
  promptCache?: MessagePromptCache;
  /** Adapter-produced structured reasoning metadata such as duration and signature. */
  reasoning?: ModelReasoning;
  reasoningParts: LLMAttemptContentPart[];
  speed?: ModelPerformance;
  /** Raw streamed thinking text; finalization converts it to the message reasoning object. */
  thinkingContent: string;
  toolCalls: MessageToolCall[];
  toolsCalling: ChatToolPayload[];
  traceId?: string;
  usage?: ModelUsage;
  /** `usage` was estimated by the host because the model reported none. */
  usageEstimated?: boolean;
}

export interface LLMAttemptInput {
  /** Assistant message this attempt streams into. */
  assistantMessageId?: string;
  attempt: number;
  context: ContextBuildOutput;
  events: AgentEvent[];
  maxAttempts: number;
  model: string;
  onFirstChunk?: () => void;
  provider: string;
  state: AgentState;
}

export type LLMAttemptExecution =
  { error: unknown; ok: false; output: LLMAttemptOutput } | { ok: true; output: LLMAttemptOutput };

export interface LLMCallErrorInput {
  error: unknown;
  events: AgentEvent[];
  interrupted: boolean;
  output?: LLMAttemptOutput;
  retryBudget?: number;
}

export interface LLMRetryInput {
  attempt: number;
  delayMs: number;
  error: ClassifiedLLMError;
  maxAttempts: number;
}

export interface LLMFallbackInput {
  /** The request that failed, so the host can match the modalities it carries. */
  context: ContextBuildOutput;
  error: unknown;
  model: string;
  provider: string;
  state: AgentState;
}

export interface LLMFallbackTarget {
  model: string;
  provider: string;
  reason: ModelFallback['reason'];
}

export interface LLMRetryPolicy {
  classifyError: (error: unknown) => ClassifiedLLMError;
  maxAttempts: (provider: string) => number;
  onError?: (input: LLMCallErrorInput) => Promise<void> | void;
  onRetry?: (input: LLMRetryInput) => Promise<void> | void;
  /**
   * Another model to run a call on after it failed for good without any output. Asked at most
   * once per run; without an answer the run ends with the error.
   */
  resolveFallback?: (input: LLMFallbackInput) => Promise<LLMFallbackTarget | undefined>;
  resolveRetryBudget: (provider: string, error: unknown) => number;
  waitForRetry?: (delayMs: number) => Promise<void>;
}

export interface LLMTraceInput {
  assistantMessageId: string;
  /** The built context this call sends, so a trace can record what the request really carries. */
  context?: ContextBuildOutput;
  conversationId?: string;
  model: string;
  provider: string;
}

/** Narrow tracing scope shared by all attempts in one package-owned call. */
export interface LLMTrace {
  close: (error?: unknown) => Promise<void> | void;
  onFirstChunk: () => void;
  recordResult?: (output: LLMAttemptOutput) => Promise<void> | void;
  run: <T>(task: () => Promise<T>) => Promise<T>;
}

/**
 * Streams a model completion. Server adapter wraps `initModelRuntimeFromDB` +
 * `ModelRuntime.chat` + `consumeStreamUntilDone`; the client adapter wraps
 * `chatService.createAssistantMessageStream`.
 *
 * Generalizes today's primitive `Agent.modelRuntime` hook. The adapter maps the
 * runtime payload to its provider format, so the package stays free of
 * `@lobechat/model-runtime`.
 */
export interface LLMTransport {
  /** Creates an optional host tracing scope; no instruction orchestration lives behind it. */
  createTrace?: (input: LLMTraceInput) => LLMTrace;
  /** Host extensions for provider retry policy and error diagnostics. */
  retryPolicy?: LLMRetryPolicy;
  /** Executes one model attempt and returns both successful or partial output. */
  runAttempt?: (input: LLMAttemptInput) => Promise<LLMAttemptExecution>;
  stream: (
    payload: LLMStreamPayload,
    handlers?: LLMStreamHandlers,
    signal?: AbortSignal,
  ) => Promise<LLMStreamResult>;
  /**
   * Streams a completion that reuses a built context as its request prefix.
   * Optional: without it, context compression always rewrites the history
   * from scratch instead of summarizing on top of a warm cache.
   */
  streamWithContext?: (
    input: LLMContextStreamInput,
    handlers?: LLMStreamHandlers,
    signal?: AbortSignal,
  ) => Promise<LLMStreamResult>;
}
