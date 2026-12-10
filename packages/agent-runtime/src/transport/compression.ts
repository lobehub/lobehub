import type { OpenAIChatMessage, UIChatMessage } from '@lobechat/types';

export interface CompressionGroupCreateInput {
  agentId?: string;
  groupId?: string;
  messageIds: string[];
  sourceGroupIds?: string[];
  threadId?: string;
  topicId: string;
  workspaceId?: string;
}

export interface CompressionGroupCreateResult {
  existingSummary?: string;
  messageGroupId: string;
  messages?: UIChatMessage[];
  messagesToSummarize: UIChatMessage[];
  signal?: AbortSignal;
}

export interface CompressionPromptInput {
  existingSummary?: string;
  /**
   * Recent messages stay verbatim after the summary (outside `messages`), so the
   * summary should lead into them rather than cover them.
   */
  hasKeptRecentHistory?: boolean;
  messages: UIChatMessage[];
}

export interface CompressionPromptResult {
  messages: OpenAIChatMessage[];
}

/** The first message of the verbatim kept tail, as the model sees it in the history. */
export interface CompressionKeptTailStart {
  /** Text content of the message; the instruction quotes its opening words. */
  content?: string;
  role: string;
  /** Tools the message calls, named when it has no text to quote. */
  toolNames?: string[];
}

export interface CompressionPrefixInstructionInput {
  /**
   * The latest user message is re-injected verbatim after the summary and is
   * not already part of the kept tail.
   */
  hasPreservedUserMessage: boolean;
  /**
   * How many persisted rows compression keeps verbatim after the summary. Only
   * approximate on the wire: providers such as Anthropic merge parallel tool
   * results into one message, so the instruction anchors on `keptTailStart`.
   */
  keptRecentMessageCount: number;
  keptTailStart?: CompressionKeptTailStart;
}

export interface CompressionModelConfig {
  model: string;
  provider: string;
}

/**
 * Text token prices of a model, in one currency per the same token count (e.g.
 * USD per 1M tokens). Only ratios between them matter.
 */
export interface CompressionModelRates {
  /** Cached-read price; absent when the model has no cache-read price. */
  cacheRead?: number;
  /** Cache-write price; absent when the model bills uncached input at `input`. */
  cacheWrite?: number;
  input: number;
  output: number;
}

export interface CompressionGroupFinalizeInput {
  agentId?: string;
  content: string;
  groupId?: string;
  messageGroupId: string;
  sourceGroupIds?: string[];
  threadId?: string;
  topicId: string;
  workspaceId?: string;
}

export interface CompressionGroupFinalizeResult {
  messages?: UIChatMessage[];
}

export interface CompressionGroupUpdateInput {
  content: string;
  messageGroupId: string;
}

export interface CompressionGroupRollbackInput {
  agentId?: string;
  error: unknown;
  groupId?: string;
  messageGroupId: string;
  threadId?: string;
  topicId: string;
  workspaceId?: string;
}

export interface CompressionGroupRollbackResult {
  messages?: UIChatMessage[];
}

/**
 * Persistence + prompt-preparation port for context compression.
 *
 * Compression is not just an LLM call: it creates a visible compressed-message
 * group, summarizes the grouped messages, then finalizes the group content.
 * Keeping those steps behind this transport lets package executors stay free of
 * database services and prompt-package dependencies.
 */
export interface CompressionTransport {
  /**
   * The user instruction appended after a reused request prefix that asks the
   * model to summarize the conversation above it. Optional: without it,
   * compression never takes the warm-prefix path.
   */
  buildPrefixInstruction?: (input: CompressionPrefixInstructionInput) => string;
  buildPrompt: (input: CompressionPromptInput) => Promise<CompressionPromptResult>;
  createGroup: (input: CompressionGroupCreateInput) => Promise<CompressionGroupCreateResult>;
  finalizeGroup: (input: CompressionGroupFinalizeInput) => Promise<CompressionGroupFinalizeResult>;
  /**
   * The cheaper model that rewrites history when the prompt cache is cold.
   * `undefined` keeps the run's own model. An explicit
   * `modelRuntimeConfig.compressionModel` on the run takes precedence.
   */
  resolveModel?: () => Promise<CompressionModelConfig | undefined>;
  /**
   * Token prices of `model`, used to decide whether compressing early on a
   * cold prompt cache pays off. Optional: without it, or when it returns
   * `undefined`, compression waits for the ordinary threshold.
   */
  resolveRates?: (model: CompressionModelConfig) => Promise<CompressionModelRates | undefined>;
  rollbackGroup?: (input: CompressionGroupRollbackInput) => Promise<CompressionGroupRollbackResult>;
  updateGroup?: (input: CompressionGroupUpdateInput) => void;
}
