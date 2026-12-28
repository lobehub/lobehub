import type { ChatToolPayload, ModelUsage } from '@lobechat/types';

import type { CompressionCacheSignal, CompressionStrategy } from './instruction';
import type { AgentState, ToolsCalling } from './state';

export interface AgentEventInit {
  type: 'init';
}

export interface AgentEventLlmStart {
  payload: unknown;
  type: 'llm_start';
}

export interface AgentEventLlmStream {
  chunk: unknown;
  type: 'llm_stream';
}

export interface AgentEventLlmResult {
  result: unknown;
  type: 'llm_result';
}

export interface AgentEventStreamRetry {
  data: {
    /** The message the next attempt streams onto, from the start. */
    assistantMessageId?: string;
    attempt: number;
    delayMs: number;
    errorType?: string;
    kind?: string;
    maxAttempts: number;
  };
  type: 'stream_retry';
}

export interface AgentEventToolPending {
  toolCalls: ToolsCalling[];
  type: 'tool_pending';
}

export interface AgentEventToolResult {
  id: string;
  result: any;
  type: 'tool_result';
}

export interface AgentEventHumanApproveRequired {
  operationId: string;
  pendingToolsCalling: ChatToolPayload[];
  type: 'human_approve_required';
}

export interface AgentEventHumanPromptRequired {
  metadata?: Record<string, unknown>;
  operationId: string;
  prompt: string;
  type: 'human_prompt_required';
}

export interface AgentEventHumanSelectRequired {
  metadata?: Record<string, unknown>;
  multi?: boolean;
  operationId: string;
  options: { label: string; value: string }[];
  prompt?: string;
  type: 'human_select_required';
}

/**
 * Standardized finish reasons
 */
export type FinishReason =
  | 'completed' // Normal completion
  | 'user_requested' // User requested to end
  | 'user_aborted' // User abort
  | 'max_steps_exceeded' // Reached maximum steps limit
  | 'max_steps_completed' // Completed after reaching max steps (forceFinish)
  | 'cost_limit_exceeded' // Reached cost limit
  | 'timeout' // Execution timeout
  | 'agent_decision' // Agent decided to finish
  | 'queued_message_interrupt' // Soft interrupt: user queued a message during execution
  | 'error_recovery' // Finished due to unrecoverable error
  | 'tool_name_unresolved' // Stopped after consecutive tool calls named tools that do not exist
  | 'system_shutdown'; // System is shutting down

export interface AgentEventDone {
  finalState: AgentState;
  reason: FinishReason;
  reasonDetail?: string;
  type: 'done';
}

export interface AgentEventError {
  error: any;
  type: 'error';
}

export interface AgentEventInterrupted {
  canResume: boolean;
  interruptedAt: string;
  interruptedInstruction?: any;
  metadata?: Record<string, unknown>;
  reason: string;
  type: 'interrupted';
}

export interface AgentEventResumed {
  metadata?: Record<string, unknown>;
  reason: string;
  resumedAt: string;
  resumedFromStep: number;
  type: 'resumed';
}

export interface AgentEventCompressionComplete {
  /** Prompt-cache warmth the path was chosen by. */
  cache?: CompressionCacheSignal;
  /** Wall time of the whole compression, failed attempts included. */
  durationMs?: number;
  /** Strategies that failed before the one that produced the summary, in order. */
  fallbackFrom?: CompressionStrategy[];
  groupId: string;
  /** Model that wrote the summary. */
  model?: string;
  parentMessageId?: string;
  provider?: string;
  strategy?: CompressionStrategy;
  type: 'compression_complete';
  /** Usage of the summary request, including cached input when the prefix was reused. */
  usage?: ModelUsage;
}

export interface AgentEventCompressionError {
  /** Wall time spent before the compression gave up. */
  durationMs?: number;
  error: unknown;
  type: 'compression_error';
}

/**
 * Events emitted by the AgentRuntime during execution
 */
export type AgentEvent =
  // Initialization
  | AgentEventInit
  // LLM streaming output
  | AgentEventLlmStart
  | AgentEventLlmStream
  | AgentEventLlmResult
  | AgentEventStreamRetry
  // Tool invocation
  | AgentEventToolPending
  | AgentEventToolResult
  // Normal completion
  | AgentEventDone
  // Error thrown
  | AgentEventError
  // Human-in-the-loop (HIL)
  | AgentEventHumanApproveRequired
  | AgentEventHumanPromptRequired
  | AgentEventHumanSelectRequired
  // Interruption and resumption
  | AgentEventInterrupted
  | AgentEventResumed
  // Context compression
  | AgentEventCompressionComplete
  | AgentEventCompressionError;
