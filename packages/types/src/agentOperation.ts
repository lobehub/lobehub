export type LoopActionStatus =
  | 'pending'
  | 'approved'
  | 'limited'
  | 'rejected'
  | 'claimed'
  | 'completed'
  | 'cancelled'
  | 'expired'
  | 'failed'
  | 'unknown';

export type LoopReservation = {
  kind: 'reservation';
  userId: string;
  digest: string;
  holderId: string;
  slotMode: 'enforced' | 'counted' | 'exempt';
  holdRequested: boolean;
  phase: 'preparing' | 'bound' | 'released' | 'needs_review' | 'settled';
  lastError?: 'RELEASE_FAILED' | 'TIMING_MISSING' | null;
  detachedAt?: string;
  /** The branch generation at admission. Lease generations can advance independently. */
  branch?: {
    id: string;
    generation: number;
    topicId: string;
    threadId?: string | null;
    workspaceId?: string | null;
  };
  reason?: string;
  durationMs?: number;
};

/** Only information needed to complete a pending cross-store delivery.
 * Never include chat contents, compiled plans, diagnostics or a checkpoint. */
export type LoopControlHead = {
  revision: number;
  ref: string;
  epoch: number;
  generation: number;
  acceptedSeq: number;
};

export type LoopControlReceipt = {
  kind: 'control';
  partition: string;
  change: string;
  requestKey: string;
  digest: string;
  previous: LoopControlHead;
  head: LoopControlHead;
  phase: string;
};

export type LoopHandoff =
  | LoopControlReceipt
  | {
      kind: 'snapshot';
      partition: string;
      epoch: number;
      claim: string;
      revision: number;
      digest: string;
      expiresAt: number;
      ready: boolean;
      uploaded?: true;
      recheckAt?: number;
    }
  | { kind: 'signal-started'; timestamp: number; until: number }
  | { kind: 'signal'; sealed: string }
  | { kind: 'repair'; after?: string }
  | { kind: 'wait'; parkId: string; epoch: number }
  | { kind: 'action'; actionId: string }
  | { kind: 'session'; key: string }
  | {
      kind: 'publication';
      revision: number;
      state: string;
      event: 'revision' | 'export' | 'expired' | 'revoked';
    }
  | LoopReservation
  | { kind: 'usage'; userId: string; workspaceId: string | null }
  | { kind: 'purge'; prefix: string; expiresAt: number; recheckAt?: number };

/** Durable receipt for a device-owned assistant message. No transcript, actor
 * or credential fields are accepted from a producer. */
export interface LoopExternalUsage {
  messageId: string;
  model?: string;
  provider?: string;
  subagent: boolean;
  usage: {
    inputCacheMissTokens?: number;
    inputCachedTokens?: number;
    inputWriteCacheTokens?: number;
    outputReasoningTokens?: number;
    totalOutputTokens?: number;
  };
}

/** Authored by a trusted Channel dispatcher. Never derived from a prompt,
 * tool invocation or a client-supplied app context. */
export interface ChannelExecutionBinding {
  executionUserId: string;
  kind: 'connected' | 'sponsored';
  requesterId: string;
  version: 1;
}

export interface AgentTurnHead {
  agentId: string | null;
  appContext: {
    sourceMessageId?: string;
    channelBinding?: ChannelExecutionBinding;
    scope?: string | null;
  } | null;
  chatGroupId: string | null;
  createdAt: Date;
  id: string;
  metadata: Record<string, unknown> | null;
  model: string | null;
  processingTimeMs: number | null;
  provider: string | null;
  startedAt: Date | null;
  status: AgentOperationStatus;
  taskId?: string | null;
  threadId: string | null;
  topicId: string | null;
  updatedAt: Date;
  userId: string;
  workspaceId: string | null;
}

export type AgentOperationStatus =
  | 'abandoned'
  | 'done'
  | 'error'
  | 'idle'
  | 'interrupted'
  | 'running'
  | 'waiting_for_async_tool'
  | 'waiting_for_client'
  | 'waiting_for_human';

/** Statuses of an operation that has not settled yet — see {@link isAgentOperationInFlight}. */
export const IN_FLIGHT_OPERATION_STATUS_LIST: readonly AgentOperationStatus[] = [
  'idle',
  'running',
  'waiting_for_async_tool',
  'waiting_for_client',
  'waiting_for_human',
];

const IN_FLIGHT_OPERATION_STATUSES = new Set<AgentOperationStatus>(IN_FLIGHT_OPERATION_STATUS_LIST);

/**
 * Whether the operation has not settled yet and may still write to its topic or
 * thread. `idle` counts: the run exists but has not started.
 */
export const isAgentOperationInFlight = (status: AgentOperationStatus): boolean =>
  IN_FLIGHT_OPERATION_STATUSES.has(status);

/**
 * The complement of {@link isAgentOperationInFlight}: the run reached a
 * terminal state and nothing will write to its topic again. Kept as an explicit
 * set rather than `!isAgentOperationInFlight(status)` so an unknown or absent
 * status (a partial row, a value from a newer build) is NOT mistaken for a
 * settled one — callers use this to decide whether there is still work to
 * retire, where a wrong "yes" silently skips a live run.
 */
const SETTLED_OPERATION_STATUSES = new Set<AgentOperationStatus>([
  'abandoned',
  'done',
  'error',
  'interrupted',
]);

export const isAgentOperationSettled = (status: AgentOperationStatus | null | undefined): boolean =>
  status != null && SETTLED_OPERATION_STATUSES.has(status);

export type AgentOperationCompletionReason =
  | 'cost_limit'
  | 'done'
  | 'error'
  | 'interrupted'
  | 'lease_expired'
  | 'max_steps'
  /**
   * The same tool call was requested over and over, or one turn requested more
   * tool calls than the burst limit; a guard cut the run short.
   */
  | 'tool_call_repeat_limit'
  | 'waiting_for_async_tool'
  | 'waiting_for_client'
  | 'waiting_for_human';

/** Private archive cursors carry no model inputs or execution credentials. */
export interface AgentTraceArchive {
  cause: string | null;
  coveredSeq: number;
  deploymentId: string;
  epoch: number;
  expectedSeq: number | null;
  expiresAt: Date;
  exportKey: string | null;
  missingReason: string | null;
  operationId: string;
  receivedSeq: number;
  retryAt: Date | null;
  revision: number;
  state: string;
}

export interface AgentTraceSegmentEntry {
  digest: string;
  objectOffset: number;
  sizeBytes: number;
}

export interface AgentTraceOperation extends AgentTurnHead {
  completedAt: Date | null;
  completionReason: AgentOperationCompletionReason | null;
  error: Record<string, unknown> | null;
  totalCost: number | null;
  totalTokens: number | null;
  traceS3Key: string | null;
}
