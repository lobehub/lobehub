export interface ClientToolTiming {
  callId: string;
  clientReceivedAt?: string;
  computeFinishedAt?: string;
  computeStartedAt?: string;
  submittedAt: string;
}

export interface ExecutionSnapshot {
  agentId?: string;
  /** Times the caller reported for the results of its own tools, by call id. */
  clientToolTimings?: ClientToolTiming[];
  completedAt?: number;
  completionReason?:
    | 'done'
    | 'error'
    | 'interrupted'
    | 'max_steps'
    | 'cost_limit'
    | 'tool_call_repeat_limit'
    | 'tool_name_unresolved'
    | 'waiting_for_human';
  error?: { type: string; message: string };
  externalRetryCount?: number;
  /** What the Go engine recorded. Step ranges are inclusive and count from 0. */
  loop?: {
    covered: number;
    engine: 'go-v1';
    missingReason?: string;
    /** Steps that are not part of this file. */
    missingSteps?: [first: number, last: number][];
    received?: number;
    state: string;
    /** Steps that refer to messages or parameters this file does not have. */
    unresolvedSteps?: [first: number, last: number][];
    version: number;
  };
  model?: string;
  operationId: string;
  provider?: string;
  retryDelayExpression?: string;
  startedAt: number;
  steps: StepSnapshot[];
  topicId?: string;
  totalCost: number;
  /**
   * Provider-native subscription credits consumed by the whole operation
   * (e.g. Qoder), for runs whose CLI bills in credits instead of tokens.
   */
  totalCredits?: number;
  totalSteps: number;
  totalTokens: number;
  traceId: string;
  userId?: string;
}

/** Reference to a sealed chunk of a partial snapshot: `steps` is its step count. */
export interface PartialChunkRef {
  id: string;
  steps: number;
}

export interface StepSnapshot {
  /**
   * Tools newly activated during this step via tool discovery.
   * Append-only delta — accumulate across steps to reconstruct full `activatedStepTools`.
   */
  activatedStepToolsDelta?: any[];
  completedAt: number;
  // LLM data
  content?: string;
  context?: {
    phase: string;
    payload?: unknown;
    stepContext?: unknown;
  };
  /**
   * Context Engine result snapshot for this step. Only present on steps where the CE ran
   * (typically `call_llm`). `undefined` means the CE did not run (e.g., `call_tool` steps).
   * Resolve it with `resolveContextEngineSteps` / `resolveCeSnapshot`, never by reading the
   * fields directly.
   *
   * Current recordings pool values: `inputRefs` maps each top-level input key to a ref, and
   * `outputRef` names an output list node `{ base?: ref, refs: ref[] }` — the messages of
   * the `base` node followed by `refs`. Every ref resolves through the `pool` of whichever
   * step of the snapshot first recorded it, so resolution does not depend on step order.
   * A long run re-sends nearly the same messages on every call; storing each message once
   * and each step's list as an extension of an earlier one keeps the trace linear in the
   * conversation instead of in steps × context size.
   *
   * Older recordings store full `input`/`output` values and omit a field that is unchanged
   * from the closest earlier step that stored it (`{}` = nothing changed). `metadata`
   * always uses this changed-fields form.
   */
  contextEngine?: {
    input?: unknown;
    inputRefs?: Record<string, string>;
    metadata?: unknown;
    output?: unknown;
    outputRef?: string;
    pool?: Record<string, unknown>;
  };
  /**
   * Provider-native subscription credits consumed by this step (e.g. Qoder),
   * when the CLI bills in credits instead of reporting token counts.
   */
  credits?: number;
  events?: Array<{ type: string; [key: string]: unknown }>;

  executionTimeMs: number;
  externalRetryCount?: number;

  inputTokens?: number;
  /**
   * Whether this step triggered context compression.
   * When true, `messagesBaseline` contains the compressed messages as a new baseline.
   */
  isCompressionReset?: boolean;

  /** Per-attempt evidence on a Go model or tool step. */
  loop?: Record<string, unknown>;
  /**
   * @deprecated Use `messagesBaseline` + `messagesDelta` for incremental format.
   * Kept for backward compatibility with old snapshots.
   */
  messages?: any[];

  /**
   * @deprecated Use `messagesBaseline` + `messagesDelta` for incremental format.
   * Kept for backward compatibility with old snapshots.
   */
  messagesAfter?: any[];

  /**
   * Full messages baseline snapshot. Only present when:
   * 1. `stepIndex === 0` (initial baseline)
   * 2. Context compression occurred (`isCompressionReset === true`)
   */
  messagesBaseline?: any[];

  /**
   * Incremental messages added by this step relative to the previous step's state.
   * For `call_llm`: typically `[assistant message]`
   * For `call_tool`: typically `[tool_result message(s)]`
   */
  messagesDelta?: any[];

  outputTokens?: number;

  reasoning?: string;
  startedAt: number;

  stepIndex: number;
  stepType: 'call_llm' | 'call_tool';

  // Tool data
  toolsCalling?: Array<{
    apiName: string;
    identifier: string;
    arguments?: string;
    id?: string;
  }>;
  /**
   * Operation-level tool set baseline. Only present at `stepIndex === 0`.
   * Immutable after operation creation — stored once to avoid per-step duplication.
   */
  toolsetBaseline?: any;
  toolsResult?: Array<{
    apiName: string;
    /**
     * Wall time the tool took on the DEVICE, by its own clock — present only
     * for calls dispatched to one, and only when the device and gateway are new
     * enough to report it. `executionTimeMs - deviceExecutionTimeMs` is the
     * dispatch overhead: how much of a device tool call is transport rather
     * than work.
     */
    deviceExecutionTimeMs?: number;
    /** Wall time the server observed for the call, dispatch included. */
    executionTimeMs?: number;
    identifier: string;
    isSuccess?: boolean;
    output?: string;
  }>;
  // Cost incurred by this step, not the whole operation.
  totalCost: number;

  // Total tokens consumed by this step, not the whole operation.
  totalTokens: number;
}

export interface SnapshotSummary {
  completionReason?: string;
  createdAt: number;
  durationMs: number;
  hasError: boolean;
  model?: string;
  operationId: string;
  totalSteps: number;
  totalTokens: number;
  traceId: string;
}
