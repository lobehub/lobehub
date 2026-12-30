export const LobeAgentIdentifier = 'lobe-agent';

export const LobeAgentApiName = {
  analyzeMedia: 'analyzeMedia',
  askUserQuestion: 'askUserQuestion',
  callSubAgent: 'callSubAgent',
  cancelSubAgent: 'cancelSubAgent',
  clearTodos: 'clearTodos',
  createPlan: 'createPlan',
  createTodos: 'createTodos',
  updatePlan: 'updatePlan',
  updateTodos: 'updateTodos',
  vent: 'vent',
} as const;

export type LobeAgentApiNameType = (typeof LobeAgentApiName)[keyof typeof LobeAgentApiName];

// ==================== Ask User Question ====================
//
// The ask-user-to-clarify capability is reused from the standalone
// `builtin-tool-user-interaction` package (which still ships independently for
// now). Re-exported here so lobe-agent consumers get the argument types from a
// single import surface while both tools coexist.
export type {
  AskUserQuestionArgs,
  AskUserQuestionItem,
  AskUserQuestionOption,
} from '@lobechat/builtin-tool-user-interaction';

// ==================== Vent ====================

/**
 * Friction categories an agent may vent about. These describe blockers in the
 * agent's own working conditions, reported back to the platform builders — not
 * user-facing answers.
 */
export const VENT_CATEGORIES = [
  'missing_tool',
  'schema_mismatch',
  'doc_conflict',
  'platform_bug',
  'env_limitation',
  'other',
] as const;

/** Severity describing how badly the friction blocked the task. */
export const VENT_SEVERITIES = ['low', 'medium', 'high'] as const;

/** Evidence reference type accepted alongside a vent. */
export const VENT_EVIDENCE_REF_TYPES = [
  'tool_call',
  'message',
  'operation',
  'topic',
  'task',
  'source',
] as const;

/** Friction category reported by a running agent. */
export type VentCategory = (typeof VENT_CATEGORIES)[number];

/** Severity assigned by the running agent to one vent. */
export type VentSeverity = (typeof VENT_SEVERITIES)[number];

/** Evidence reference type accepted alongside a vent. */
export type VentEvidenceRefType = (typeof VENT_EVIDENCE_REF_TYPES)[number];

/** Optional reference that grounds one vent report. */
export interface VentEvidenceRef {
  /** Stable evidence identifier in its source domain. */
  id: string;
  /** Optional short note explaining why this evidence matters. */
  summary?: string;
  /** Evidence object type. */
  type: VentEvidenceRefType;
}

/** Parameters for the vent API. */
export interface VentParams {
  /** How many times the agent failed at this before venting. */
  attempts?: number;
  /** Friction category the vent is about. */
  category: VentCategory;
  /** What happened, what was expected, and what is blocked. */
  details: string;
  /** Evidence references that ground the report. */
  evidenceRefs?: VentEvidenceRef[];
  /** Severity describing how badly the friction blocked the task. */
  severity: VentSeverity;
  /** One-line summary of the friction. */
  summary: string;
  /** Tool / API / surface involved, when one specific component is to blame. */
  toolName?: string;
}

export type VentRejectionReason =
  'duplicate' | 'empty_content' | 'invalid_category' | 'invalid_severity' | 'rate_limited';

export type VentStateReason = VentRejectionReason | 'missing_context' | 'runtime_error' | null;

/** State persisted on the vent tool message for inspector display. */
export interface VentState {
  /** Friction category for inspector display. */
  category?: VentCategory;
  /** Rejection or runtime reason. */
  reason?: VentStateReason;
  /** Whether the vent crossed the recording boundary. */
  recorded: boolean;
  /** Severity for inspector display. */
  severity?: VentSeverity;
  /** Stable vent id for recorded reports. */
  ventId?: null | string;
}

export interface AnalyzeMediaParams {
  question: string;
  refs?: string[];
  urls?: string[];
}

export interface AnalyzeMediaFileSummary {
  id?: string;
  name: string;
  ref: string;
  type: 'audio' | 'image' | 'video';
}

export interface AnalyzeMediaState {
  files?: AnalyzeMediaFileSummary[];
  model?: string;
  provider?: string;
  trigger?: string;
  usage?: unknown;
}

// ==================== Sub-Agent ====================

/**
 * Parameters for callSubAgent API
 * Dispatch a single sub-agent.
 */
export interface CallSubAgentParams {
  description: string;
  inheritMessages?: boolean;
  instruction: string;
  /**
   * Start the sub-agent and return right away instead of waiting for it. The
   * parent keeps working; when the sub-agent finishes, its result reaches the
   * parent as a new message (waking it up if its turn has already ended).
   */
  runInBackground?: boolean;
  runInClient?: boolean;
  /**
   * Id of an earlier sub-agent (from its result's `<sub_agent id>` trailer).
   * When set, `instruction` is sent as a new turn to that same sub-agent, which
   * keeps its previous history, instead of starting a fresh one.
   */
  subAgentId?: string;
  /** Stop the sub-agent after this many ms. Defaults to {@link DEFAULT_SUB_AGENT_TIMEOUT_MS}. */
  timeout?: number;
}

/** `callSubAgent` deadline when the call sets no `timeout` (the manifest documents it as 30 min). */
export const DEFAULT_SUB_AGENT_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Shortest `callSubAgent` timeout accepted. Anything below reads as seconds or
 * minutes passed for milliseconds and would stop the sub-agent at once.
 */
export const MIN_SUB_AGENT_TIMEOUT_MS = 60 * 1000;

/**
 * How long past its deadline a `callSubAgent` child may take to write its
 * wrap-up summary: finishing the step in flight plus one tool-less LLM call.
 * Past it the child is stopped instead.
 */
export const SUB_AGENT_TIMEOUT_GRACE_MS = 3 * 60_000;

/**
 * Parameters for cancelSubAgent API
 * Stop a running sub-agent dispatched earlier by callSubAgent.
 */
export interface CancelSubAgentParams {
  /** Why the sub-agent is no longer needed; kept on the tool call for the UI. */
  reason?: string;
  /** Id of the sub-agent to stop (from its `<sub_agent id>` trailer). */
  subAgentId: string;
}

/** State persisted on the cancelSubAgent tool message. */
export interface CancelSubAgentState {
  /**
   * - `cancelled`: the sub-agent was stopped.
   * - `not_running`: it had already finished or stopped; nothing was cancelled.
   */
  status: 'cancelled' | 'not_running';
  threadId: string;
}

/** Execution stats reported back by a finished sub-agent run. */
export interface SubAgentRunStats {
  /** Model the sub-agent ran on */
  model?: string;
  /**
   * Cost of the sub-agent run. Carried here (rather than only on the child's own
   * messages) because the parent's usage tray sums per-message usage, and the
   * sub-agent's messages live in an isolation thread the parent never loads —
   * this tool message is where the child's spend enters the parent's ledger.
   */
  totalCost?: number;
  /** Input tokens consumed by the sub-agent run */
  totalInputTokens?: number;
  /** Output tokens produced by the sub-agent run */
  totalOutputTokens?: number;
  /** Total tokens consumed by the sub-agent run */
  totalTokens?: number;
  /** Number of tool calls the sub-agent made */
  totalToolCalls?: number;
}

/**
 * State persisted on the callSubAgent tool message.
 *
 * The sub-agent runs in an isolated Thread via the current runtime; the Render
 * uses `threadId` to open that Thread in the portal, and the stats feed the
 * Inspector row.
 */
export interface CallSubAgentState extends SubAgentRunStats {
  /**
   * Started with `runInBackground`: the tool result is only the start receipt,
   * and the sub-agent's answer is delivered to the parent as a separate
   * message. The completion bridge reads this to choose that delivery instead
   * of backfilling the result and resuming a parked parent.
   */
  background?: boolean;
  /**
   * When the finished background result was handed to the parent. Unset while
   * the result is still waiting for the parent's conversation to go idle.
   */
  deliveredAt?: string;
  /**
   * Live totals streamed from the running sub-agent, patched into the store in
   * memory only (never persisted). Held in its own key so it can't be mistaken
   * for the authoritative flat stats, which are written exactly once — by the
   * completion bridge — when the run finishes.
   */
  progress?: SubAgentRunStats;
  /**
   * Final answer of a background run, held here for its delivery to the parent
   * — the tool result itself stays the start receipt the parent already read.
   */
  result?: string;
  /**
   * Who a background run's answer is delivered as: the named `callAgent`
   * target, or the parent itself (with the call's description) for a clone.
   */
  sender?: { agentId: string; name: string };
  status?: 'pending' | 'completed' | 'error';
  /**
   * This call sent its instruction to a sub-agent that was still running: it
   * was queued for that run's next step, and the row only holds the receipt.
   */
  steered?: boolean;
  threadId: string;
  /**
   * The run hit its `timeout`. With `status: 'completed'` it wrapped up and the
   * result is its summary, marked as cut short; with `status: 'error'` it was
   * stopped before it could, and the result says so.
   */
  timedOut?: boolean;
}

// ==================== Todo Item ====================

/** Status of a todo item */
export type TodoStatus = 'todo' | 'processing' | 'completed';

export interface TodoItem {
  /** Status of the todo item */
  status: TodoStatus;
  /** The todo item text */
  text: string;
}

/** Get the next status in the cycle: todo → processing → completed → todo */
export const getNextTodoStatus = (current: TodoStatus): TodoStatus => {
  const cycle: TodoStatus[] = ['todo', 'processing', 'completed'];
  const index = cycle.indexOf(current);
  return cycle[(index + 1) % cycle.length];
};

export interface TodoList {
  items: TodoItem[];
  updatedAt: string;
}

/** Alias for TodoList, used for state storage in Plan metadata */
export type TodoState = TodoList;

// ==================== Todo Params ====================

/**
 * Create new todo items
 * - AI input: { adds: string[] } - array of text strings from AI
 * - After user edit: { items: TodoItem[] } - saved format with TodoItem objects
 */
export interface CreateTodosParams {
  /** Array of text strings from AI */
  adds?: string[];
  /** Array of TodoItem objects (saved format after user edit) */
  items?: TodoItem[];
}

/**
 * Update operation types for batch updates
 */
export type TodoUpdateOperationType = 'add' | 'update' | 'remove' | 'complete' | 'processing';

/**
 * Single update operation
 */
export interface TodoUpdateOperation {
  /** For 'update', 'remove', 'complete', 'processing': the index of the item (0-based) */
  index?: number;
  /** For 'update': the new text */
  newText?: string;
  /** For 'update': the new status */
  status?: TodoStatus;
  /** For 'add': the text to add */
  text?: string;
  /**
   * Operation type. Required by the manifest schema, but weak
   * instruction-following models omit it in practice, so the runtime infers it
   * from the other fields when the intent is unambiguous.
   */
  type?: TodoUpdateOperationType;
}

/**
 * Update todo list with batch operations
 * Supports: add, update, remove, complete, processing
 */
export interface UpdateTodosParams {
  /** Array of update operations to apply */
  operations: TodoUpdateOperation[];
}

/**
 * Clear todo items
 */
export interface ClearTodosParams {
  /** Clear mode: 'completed' only clears done items, 'all' clears everything */
  mode: 'completed' | 'all';
}

// ==================== Todo State Types for Render ====================

export interface CreateTodosState {
  /** Items that were created */
  createdItems: string[];
  /** Current todo list after creation */
  todos: TodoList;
}

export interface UpdateTodosState {
  /** Operations that were applied */
  appliedOperations: TodoUpdateOperation[];
  /** Current todo list after update */
  todos: TodoList;
}

export interface CompleteTodosState {
  /** Indices that were completed */
  completedIndices: number[];
  /** Current todo list after completion */
  todos: TodoList;
}

export interface RemoveTodosState {
  /** Indices that were removed */
  removedIndices: number[];
  /** Current todo list after removal */
  todos: TodoList;
}

export interface ClearTodosState {
  /** Number of items cleared */
  clearedCount: number;
  /** Mode used for clearing */
  mode: 'completed' | 'all';
  /** Current todo list after clearing */
  todos: TodoList;
}

// ==================== Planning Params ====================

/**
 * Create a high-level plan document
 * Plans define the strategic direction (what and why), not actionable steps
 *
 * Field mapping to Document:
 * - goal -> document.title
 * - description -> document.description
 * - context -> document.content
 */
export interface CreatePlanParams {
  /** Detailed context, background, constraints (maps to document.content) */
  context?: string;
  /** Brief summary of the plan (maps to document.description) */
  description: string;
  /** The main goal or objective to achieve (maps to document.title) */
  goal: string;
}

export interface UpdatePlanParams {
  /** Mark plan as completed */
  completed?: boolean;
  /** Updated context (maps to document.content) */
  context?: string;
  /** Updated description (maps to document.description) */
  description?: string;
  /** Updated goal (maps to document.title) */
  goal?: string;
  /** Plan ID to update */
  planId: string;
}

// ==================== Plan Result Types ====================

/**
 * A high-level plan document
 * Contains goal and context, but no steps (steps are managed via Todos)
 *
 * Field mapping to Document:
 * - goal -> document.title
 * - description -> document.description
 * - context -> document.content
 */
export interface Plan {
  /** Whether the plan is completed */
  completed: boolean;
  /** Detailed context, background, constraints (maps to document.content) */
  context?: string;
  /** Creation timestamp */
  createdAt: string;
  /** Brief summary of the plan (maps to document.description) */
  description: string;
  /** The main goal or objective (maps to document.title) */
  goal: string;
  /** Unique plan identifier */
  id: string;
  /** Last update timestamp */
  updatedAt: string;
}

// ==================== Plan State Types for Render ====================

export interface CreatePlanState {
  /** The created plan document */
  plan: Plan;
}

export interface UpdatePlanState {
  /** The updated plan document */
  plan: Plan;
}
