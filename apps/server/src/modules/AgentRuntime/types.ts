import type {
  LlmCancelData,
  LlmExecuteData,
  ToolExecuteData,
} from '@lobechat/agent-gateway-client';
import {
  type AgentEvent,
  type AgentRuntimeContext,
  type AgentState,
} from '@lobechat/agent-runtime';
import { type FollowUpBehavior, type UIChatMessage } from '@lobechat/types';

import {
  type StreamChunkData,
  type StreamEvent,
  type StreamHistoryPage,
} from './StreamEventManager';

/** What a save replaced. */
export interface SaveStateResult {
  /** The persisted status right before this save; absent when there was none. */
  previousStatus?: AgentState['status'];
}

export interface StepResult {
  events?: AgentEvent[];
  executionTime: number;
  newState: AgentState;
  nextContext?: AgentRuntimeContext;
  stepIndex: number;
}

export interface AgentOperationMetadata {
  /**
   * The client that started this operation renders structured recovery cards
   * inside failed image-generation tool results (`image_tool_error_card`).
   * Stored in the small metadata hash so continuations and member runs can read
   * it without loading the full `agent_runtime_state` blob.
   */
  acceptsImageToolErrorCard?: boolean;
  /**
   * The client that started this operation handles `member_runtime_end`. Only
   * then does the Gateway stream notifier rename a mirrored group member's
   * terminal on this operation's channel; a client released before the rename
   * still gets the verbatim `agent_runtime_end` it retires member columns on.
   */
  acceptsMemberRuntimeEnd?: boolean;
  createdAt: string;
  lastActiveAt: string;
  /**
   * When set, the Gateway stream notifier mirrors this operation's stream events
   * onto the named operation's Gateway channel as well (single-connection
   * multiplexing). Used so a broadcast member's streaming events also flow down
   * the supervisor's existing WebSocket — the supervisor's own operationId —
   * instead of stranding on a member channel nobody subscribes to.
   */
  mirrorToOperationId?: string;
  modelRuntimeConfig?: any;
  status: AgentState['status'];
  /**
   * Gateway WS channel owner when it differs from the executing user. For
   * shared-agent visitor runs the operation EXECUTES as the creator
   * (`userId`), but only the visitor may subscribe to its stream — the
   * gateway registers the channel under this id and rejects other subs.
   */
  streamOwnerUserId?: string;
  totalCost: number;
  totalSteps: number;
  userId?: string;
  /**
   * Workspace the operation runs in (null/undefined = personal). Persisted so
   * queue workers (e.g. QStash `runStep`) can reconstruct a workspace-scoped
   * runtime; without it the runtime is personal-scoped and message/topic
   * lookups miss workspace-scoped rows.
   */
  workspaceId?: string;
}

export interface PublishAgentRuntimeEndParams {
  finalState: any;
  /** Protocol-v2 native run: terminal reconciliation arrived as message_patch. */
  messagePatchMode?: boolean;
  /** Last message patch revision the client must have applied before settling. */
  messageRevision?: number;
  operationId: string;
  reason?: string;
  reasonDetail?: string;
  stepIndex: number;
  /**
   * Canonical UIChatMessage[] snapshot of the topic at terminal-state time.
   * When present, the client uses this directly as Source of Truth instead
   * of refetching from DB.
   */
  uiMessages?: UIChatMessage[];
}

/**
 * Agent State Manager Interface
 * Abstract interface for state persistence, supports Redis and in-memory implementations
 */
export interface IAgentStateManager {
  /**
   * Clean up expired operation data
   */
  cleanupExpiredOperations: () => Promise<number>;

  /** Drop the inline step loop's parked envelope, if this owner still holds the lock. */
  clearInlineResume: (operationId: string, ownerId: string) => Promise<void>;

  /**
   * Create new operation metadata
   */
  createOperationMetadata: (
    operationId: string,
    data: {
      /** See {@link AgentOperationMetadata.acceptsImageToolErrorCard}. */
      acceptsImageToolErrorCard?: boolean;
      /** See {@link AgentOperationMetadata.acceptsMemberRuntimeEnd}. */
      acceptsMemberRuntimeEnd?: boolean;
      mirrorToOperationId?: string;
      modelRuntimeConfig?: any;
      /**
       * Agent Share visitor runs only: the visitor's id, under which the
       * gateway WS channel is registered (the op itself executes as the
       * creator, `userId`). Its presence also marks the op as a share run for
       * a queue worker that never saw `publishAgentRuntimeInit`.
       */
      streamOwnerUserId?: string;
      userId?: string;
      workspaceId?: string;
    },
  ) => Promise<void>;

  /**
   * Delete all data for Agent operation
   */
  deleteAgentOperation: (operationId: string) => Promise<void>;

  /**
   * Close connections
   */
  disconnect: () => Promise<void>;

  /**
   * Get all active operations
   */
  getActiveOperations: () => Promise<string[]>;

  /**
   * Get execution history
   */
  getExecutionHistory: (operationId: string, limit?: number) => Promise<any[]>;

  /**
   * Get operation metadata. A failed read resolves `null` like a missing
   * operation unless `throwOnError` is set, which rethrows the read error.
   */
  getOperationMetadata: (
    operationId: string,
    options?: { throwOnError?: boolean },
  ) => Promise<AgentOperationMetadata | null>;

  /**
   * The Follow-up behavior the client flagged its queued messages with, or
   * `undefined` when it named none (an older client: the setting decides).
   */
  getQueuedMessagesMode: (operationId: string) => Promise<FollowUpBehavior | undefined>;

  /**
   * Get statistics
   */
  getStats: () => Promise<{
    activeOperations: number;
    completedOperations: number;
    errorOperations: number;
    totalOperations: number;
  }>;

  /**
   * Whether the client flagged user messages queued behind this operation
   * (see `setQueuedMessages`). Cheap to read at every step boundary.
   */
  hasQueuedMessages: (operationId: string) => Promise<boolean>;

  /**
   * Check the interrupt sentinel written by `markInterrupted`. Cheap enough
   * to poll, unlike `loadAgentState` which pulls the whole state blob.
   */
  isInterrupted: (operationId: string) => Promise<boolean>;

  /**
   * Whether some worker currently holds the operation's step lock, i.e. a step
   * is executing right now. Every write a step makes (a parked shell's
   * placeholder among them) happens under this lock, so once it is free
   * nothing is about to write one.
   */
  isStepLockHeld: (operationId: string) => Promise<boolean>;

  /**
   * Whether the run was stopped: the interrupt sentinel, or a persisted
   * `interrupted` status (some stops write only that). One round trip.
   */
  isStopped: (operationId: string) => Promise<boolean>;

  /**
   * Load Agent state
   */
  loadAgentState: (operationId: string) => Promise<AgentState | null>;

  /**
   * Read only the persisted state's `status`. Use it instead of
   * `loadAgentState` when the status is all the caller needs: the Redis
   * implementation reads one hash field rather than the whole state blob.
   */
  loadAgentStatus: (operationId: string) => Promise<AgentState['status'] | null>;

  /** Read the inline step loop's parked envelope, if any. */
  loadInlineResume: (operationId: string) => Promise<null | string>;

  /**
   * Set the interrupt sentinel for the operation, alongside the
   * authoritative `status: 'interrupted'` in the persisted state.
   */
  markInterrupted: (operationId: string) => Promise<void>;

  /**
   * Record that a device completion for this call found no placeholder, and
   * return when the first such miss happened (epoch ms). Lets the completion
   * path bound how long it keeps asking the device to resend.
   */
  noteDeferredShellMiss: (
    operationId: string,
    toolCallId: string,
    ttlSeconds: number,
  ) => Promise<number>;

  /**
   * Extend the step execution lock if it is still owned by the caller.
   */
  refreshStepLock: (
    operationId: string,
    stepIndex: number,
    ttlSeconds: number,
    ownerId?: string,
  ) => Promise<boolean>;

  /**
   * Release the step execution lock.
   */
  releaseStepLock: (operationId: string, stepIndex: number, ownerId?: string) => Promise<void>;

  /**
   * Save Agent state; resolves with the status it replaced
   */
  saveAgentState: (operationId: string, state: AgentState) => Promise<SaveStateResult>;

  /**
   * Park the envelope for the step an inline loop is about to run, so a
   * redelivery can resume from it if the loop dies mid-run.
   */
  saveInlineResume: (operationId: string, serialized: string) => Promise<boolean>;

  /**
   * Save step execution result; resolves with the status it replaced
   */
  saveStepResult: (operationId: string, stepResult: StepResult) => Promise<SaveStateResult>;

  /**
   * Record whether the client still holds user messages queued behind this
   * operation. The agent reads it at the next step boundary and hands the turn
   * back early, so the follow-up runs as the next turn instead of waiting for
   * the whole run to finish.
   */
  setQueuedMessages: (
    operationId: string,
    pending: boolean,
    followUpMode?: FollowUpBehavior,
  ) => Promise<void>;

  /**
   * Atomically try to claim a step for execution (distributed lock).
   * Returns true if the lock was acquired, false if another execution already holds it.
   */
  tryClaimStep: (
    operationId: string,
    stepIndex: number,
    ttlSeconds?: number,
    ownerId?: string,
  ) => Promise<boolean>;
}

/**
 * Stream Event Manager Interface
 * Abstract interface for stream event publishing, supports Redis and in-memory implementations
 */
export interface LlmExecuteDispatchResult {
  /** Clients the gateway reached right away; a late subscriber still gets it from replay. */
  delivered?: number;
  /** False when the gateway lacks the relay routes and the event was broadcast instead. */
  routed: boolean;
}

export interface IStreamEventManager {
  /**
   * Clean up stream data for operation
   */
  cleanupOperation: (operationId: string) => Promise<void>;

  /** Optional: the relayed attempt is over; the gateway stops replaying it. */
  closeLlmCall?: (operationId: string, callId: string) => Promise<void>;

  /** Optional: end a one-shot relay channel's gateway session. */
  closeLlmRelayChannel?: (channel: string) => Promise<void>;

  /**
   * Remove entries from an operation's stream. Used to drop a snapshot chunk
   * once a newer one supersedes it, so a stream retains one copy instead of
   * every intermediate version. Live consumers are unaffected: they already
   * received the removed entries.
   */
  deleteStreamEvents: (operationId: string, eventIds: string[]) => Promise<void>;

  /**
   * Close connections
   */
  disconnect: () => Promise<void>;

  /**
   * Wait for the gateway pushes this process issued for an operation to land.
   * Only the gateway-backed manager has anything to drain; the invocation that
   * produced the pushes calls it before it can be frozen or handed over.
   */
  drainPushes?: (operationId: string) => Promise<void>;

  /**
   * Get count of active operations
   */
  getActiveOperationsCount: () => Promise<number>;

  /**
   * Get stream event history
   */
  getStreamHistory: (operationId: string, count?: number) => Promise<StreamEvent[]>;

  getStreamHistoryPage: (
    operationId: string,
    cursor?: string,
    limit?: number,
  ) => Promise<StreamHistoryPage>;

  /**
   * Optional: tell the gateway that this operation is deliberately silent
   * because it is waiting on a deferred tool result.
   *
   * The gateway's inactivity watchdog treats silence as a dead agent-runtime
   * function. A parked operation emits nothing until its result arrives — for a
   * shell command that can be tens of minutes — so without this it is rewritten
   * as `Operation abandoned: inactivity_watchdog` mid-wait. The deadline
   * replaces the watchdog window until the first real event clears it.
   *
   * Absent on managers without a gateway (local/desktop runs have no watchdog
   * to satisfy). Resolves to `false` when the gateway does not implement the
   * route, so callers can fall back to their own timeout.
   */
  markOperationParked?: (
    operationId: string,
    /**
     * `stepIndex` is the parking step: its own later events must not end the
     * park, only a later step (the resume) or the run ending does.
     */
    params: { parkedUntil: number; reason?: string; stepIndex?: number },
  ) => Promise<boolean>;

  /**
   * Optional: open a one-shot relay channel on the gateway, owned by `userId`.
   * Present only with a gateway, like {@link sendLlmExecute}.
   */
  openLlmRelayChannel?: (channel: string, userId: string) => Promise<void>;

  /**
   * Publish Agent runtime end event.
   *
   * `uiMessages` is the canonical UIChatMessage[] snapshot of the topic at
   * terminal-state time so the client can use the pushed payload as Source
   * of Truth instead of refetching from DB. Optional: callers without DB
   * access may omit it and the client falls back to its existing behaviour.
   */
  publishAgentRuntimeEnd: (params: PublishAgentRuntimeEndParams) => Promise<string>;

  /**
   * Publish Agent runtime initialization event
   */
  publishAgentRuntimeInit: (operationId: string, initialState: any) => Promise<string>;

  /**
   * Publish stream content chunk
   */
  publishStreamChunk: (
    operationId: string,
    stepIndex: number,
    chunkData: StreamChunkData,
  ) => Promise<string>;

  /**
   * Publish stream event
   */
  publishStreamEvent: (
    operationId: string,
    event: Omit<StreamEvent, 'operationId' | 'timestamp'>,
  ) => Promise<string>;

  /**
   * Publish several events of one operation in order, in one storage round
   * trip. Optional: a manager without it is driven one event at a time.
   * `onStored` is called with the index of each event in the stored prefix,
   * up to the first one that failed, so a caller latches only those as
   * published and a retry republishes the rest in order. Resolves once every
   * event is stored; returns the stream ids in event order.
   */
  publishStreamEvents?: (
    operationId: string,
    events: Array<Omit<StreamEvent, 'operationId' | 'timestamp'>>,
    onStored?: (index: number) => void,
  ) => Promise<string[]>;

  /**
   * Single bounded read of a stream — the long-poll primitive. Returns every
   * event after `lastEventId`, blocking up to `blockMs` for the first one; on
   * timeout returns an empty list. The returned `lastEventId` is always a
   * CONCRETE stream id (never the `'$'` sentinel), so the caller can immediately
   * re-poll from it without a gap. Unlike `subscribeStreamEvents` this does NOT
   * loop — one request, one bounded wait.
   *
   * Used by the heterogeneous `lh hetero exec` producer (which holds only an
   * op-scoped JWT + tRPC, never Redis) to pull `agent_intervention_response`
   * back into its in-process `AskUserBridge`. See `aiAgent.waitInterventionResponse`.
   */
  readEventsOnce: (
    operationId: string,
    lastEventId?: string,
    blockMs?: number,
  ) => Promise<{ events: StreamEvent[]; lastEventId: string }>;

  /** Optional: stop a relayed LLM attempt on every client (`llm_cancel`). */
  sendLlmCancel?: (
    operationId: string,
    data: LlmCancelData & { stepIndex: number },
  ) => Promise<void>;

  /**
   * Optional: hand a relayed LLM attempt (`llm_execute`) to the user's device
   * through the Agent Gateway, routed to the client that started the run.
   * Absent on managers without a gateway; callers publish a stream event then.
   */
  sendLlmExecute?: (operationId: string, data: LlmExecuteData) => Promise<LlmExecuteDispatchResult>;

  /**
   * Optional: dispatch a tool execution request to the client via Agent Gateway.
   * Rejects if the gateway is unavailable — callers decide their fallback path.
   * Only present on implementations that speak to a live gateway (not on the
   * in-memory / Redis-only managers).
   */
  sendToolExecute?: (operationId: string, data: ToolExecuteData) => Promise<void>;

  /**
   * Subscribe to stream events (for SSE endpoint)
   */
  subscribeStreamEvents: (
    operationId: string,
    lastEventId: string,
    onEvents: (events: StreamEvent[]) => void,
    signal?: AbortSignal,
  ) => Promise<void>;
}
