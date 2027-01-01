import type { ModelWaitChange, UIChatMessage } from '@lobechat/types';

// ─── Agent Stream Event (mirrors server StreamEvent) ───

/**
 * Stream features a client declares when it starts a run
 * (`aiAgent.execAgent`'s `streamFeatures`), so the server only sends event
 * shapes that client understands.
 *
 * - `member_runtime_end`: a mirrored group member's terminal arrives on the
 *   supervisor's channel as `member_runtime_end` instead of `agent_runtime_end`.
 * - `file_works`: pushed message snapshots and patches may carry `file` Work
 *   summaries. Released desktop builds predate that Work type and crash on it,
 *   so the server keeps it out of the push unless the client declares this.
 * - `image_tool_error_card`: the client renders custom tool-level recovery cards
 *   for failed image-generation calls, so the server may stop execution after
 *   terminal account/workspace errors instead of running a follow-up LLM step.
 */
export type AgentStreamClientFeature =
  'artboard_works' | 'file_works' | 'image_tool_error_card' | 'member_runtime_end';

export type AgentStreamEventType =
  | 'agent_runtime_init'
  | 'agent_runtime_end'
  /**
   * A mirrored operation's terminal, delivered on another operation's channel
   * (a group member finishing, forwarded onto the supervisor's socket). Same
   * payload as `agent_runtime_end`, but NOT terminal for the channel it rides
   * on: the gateway only closes a session on `agent_runtime_end`.
   */
  | 'member_runtime_end'
  | 'stream_start'
  | 'stream_chunk'
  | 'stream_end'
  /**
   * Producer-side boundary meaning this operation will not emit more visible
   * assistant/tool/intervention output. The operation may still wait for
   * `agent_runtime_end` to finish terminal bookkeeping.
   */
  | 'visible_output_end'
  | 'stream_retry'
  | 'tool_start'
  | 'tool_end'
  | 'tool_execute'
  /**
   * Snapshot of one background task a heterogeneous agent's tool started
   * (Claude Code `run_in_background` Bash, Monitor). Persisted on that tool
   * message's `pluginState.backgroundTask`.
   */
  | 'background_task'
  /**
   * Server → executor client: run one LLM attempt for a model provider only
   * the user's device can reach, and upload its protocol chunks back over
   * HTTP (`/api/agent/llm-relay/:callId/chunks`). See {@link LlmExecuteData}.
   */
  | 'llm_execute'
  /** Server → executor client: stop a relayed LLM attempt. See {@link LlmCancelData}. */
  | 'llm_cancel'
  /**
   * Producer-side tool result content (heterogeneous CLI agents emit this
   * separately from `tool_end`; gateway-driven runs do not). Kept in the
   * wire union so consumers can pattern-match without casting.
   */
  | 'tool_result'
  /**
   * Producer needs structured input from the user mid-run (e.g. CC's
   * AskUserQuestion delivered via a local MCP server). Distinct from
   * `tool_execute` — that one means "client, please run this tool"; this
   * one means "user, please answer these questions". Renderer surfaces a
   * dedicated UI; the producer's MCP handler stays pending until the
   * paired `agent_intervention_response` resolves it (or the deadline
   * passes / the op is cancelled).
   */
  | 'agent_intervention_request'
  /**
   * The user's answer to a prior `agent_intervention_request`. Flows back
   * to the producer (Electron main → MCP handler resolve, sandbox →
   * server bus → CLI). Carries either a structured `result` or a
   * cancellation marker.
   */
  | 'agent_intervention_response'
  /**
   * A heterogeneous agent called a caller tool (`POST /runs` `tools`) through
   * `lobe_cc`; the producer's MCP handler stays pending until the paired
   * `caller_tool_response` (the caller's `POST /runs/{id}/tool-results`).
   */
  | 'caller_tool_request'
  | 'caller_tool_response'
  /**
   * Protocol-v2-only canonical conversation delta. Native server agent runs
   * emit one after each durable step instead of repeating the whole topic on
   * every `step_start` / `agent_runtime_end` boundary.
   */
  | 'message_patch'
  | 'step_start'
  | 'step_complete'
  /**
   * Lightweight invalidation signal emitted by `agentNotify.notify` when a
   * remote hetero agent (openclaw / hermes) writes a message to DB via
   * `lh notify`. The frontend reacts by calling `fetchAndReplaceMessages` —
   * no content is carried in the event itself (DB is the source of truth).
   */
  | 'notify_update'
  /** Scope-versioned projection from a Go-owned turn. */
  | 'turn_view'
  | 'error';

export interface AgentStreamEvent {
  data: any;
  id?: string;
  operationId: string;
  stepIndex: number;
  timestamp: number;
  type: AgentStreamEventType;
}

export interface MessagePatchUpsert {
  /** Immediate predecessor in the canonical top-level message list. */
  afterId: string | null;
  message: UIChatMessage;
}

/**
 * Operation-local, monotonic patch carried only by Gateway mux / protocol v2.
 * A missing revision is recovered with one normal message-list fetch.
 */
export interface MessagePatchData {
  deletes: string[];
  revision: number;
  upserts: MessagePatchUpsert[];
}

export type StreamChunkType =
  | 'text'
  | 'reasoning'
  | 'tool_state'
  | 'tools_calling'
  | 'image'
  | 'grounding'
  | 'base64_image'
  | 'content_part'
  | 'reasoning_part';

export interface StreamChunkData {
  chunkType: StreamChunkType;
  content?: string;
  contentParts?: Array<{ text: string; type: 'text' } | { image: string; type: 'image' }>;
  grounding?: any;
  imageList?: any[];
  images?: any[];
  pluginState?: Record<string, unknown>;
  reasoning?: string;
  reasoningParts?: Array<{ text: string; type: 'text' } | { image: string; type: 'image' }>;
  /**
   * Set when the chunk re-publishes output the server received from a relayed
   * LLM attempt (`llm_execute`). The executor client already rendered that
   * output locally, so it skips text/reasoning chunks carrying a call id it ran.
   */
  relayCallId?: string;
  /**
   * `lh hetero exec` coalesces main-agent text deltas into full-text
   * snapshots: `content` carries the WHOLE message so far and must replace
   * the accumulated text, not append to it. Absent on plain deltas.
   *
   * `splice` carries only the text from `snapshotOffset` on:
   * `text = text.slice(0, snapshotOffset) + content`. It is idempotent like
   * `replace` but keeps a long answer from being re-sent whole on every request.
   * A reader that predates it treats it as a plain delta, which is still correct
   * for an in-order event (offset == current length).
   */
  snapshotMode?: 'replace' | 'splice';
  /** Start of the region `content` replaces when `snapshotMode` is `splice`. */
  snapshotOffset?: number;
  /**
   * Sequence for `replace` snapshots. Text/reasoning producers keep it
   * operation-monotonic; `tool_state` keeps it monotonic per toolCallId.
   * Consumers drop a snapshot whose seq is ≤ the matching last-applied one.
   */
  snapshotSeq?: number;
  toolCallId?: string;
  toolsCalling?: any[];
}

/** Replace-only, non-terminal state snapshot for a running tool message. */
export interface ToolStateChunkData {
  chunkType: 'tool_state';
  pluginState: Record<string, unknown>;
  snapshotMode: 'replace';
  snapshotSeq: number;
  /** Subagent context is intentionally structural to avoid a package cycle. */
  subagent?: { parentToolCallId: string; [key: string]: unknown };
  toolCallId: string;
}

// ─── Typed Event Data ───

/**
 * The assistant message row the server created for this step.
 *
 * `id` is always present. Newer servers also ship the seed fields the client
 * needs to insert the message into its local store: the `step_start`
 * uiMessages snapshot is resolved BEFORE this row is created, so the snapshot
 * never contains it — without a local insert, every stream_chunk/stream_end
 * dispatch for the step targets a missing id and is silently dropped
 *. Older servers send only `{ id}`; clients fall back to a DB
 * refetch in that case.
 */
export interface StreamStartAssistantMessage {
  agentId?: string | null;
  /** Server creation time (epoch ms). Absent from older servers. */
  createdAt?: number;
  groupId?: string | null;
  id: string;
  model?: string | null;
  parentId?: string | null;
  provider?: string | null;
  role?: string;
  threadId?: string | null;
  topicId?: string | null;
}

/**
 * A follow-up the server joined into the running turn: the user message this
 * step's assistant row hangs off. It is created mid-run, after the
 * `step_start` snapshot, so without it the client has no copy until the step
 * ends and the queued message vanishes from both the tray and the chat.
 */
export interface StreamStartParentMessage {
  /** Agent the row was persisted under (the executing agent). Absent from older servers. */
  agentId?: string | null;
  content: string;
  /** Server creation time (epoch ms). Absent from older servers. */
  createdAt?: number;
  id: string;
  imageList?: UIChatMessage['imageList'];
  metadata?: Record<string, unknown> | null;
  parentId?: string | null;
  role: 'user';
}

export interface StreamStartData {
  assistantMessage: StreamStartAssistantMessage;
  model?: string;
  /** Sent only when the parent is a steer user message. */
  parentMessage?: StreamStartParentMessage;
  provider?: string;
}

export interface ToolStartData {
  parentMessageId: string;
  toolCalling: Record<string, unknown>;
}

export interface ToolEndData {
  executionTime?: number;
  isSuccess: boolean;
  payload?: Record<string, unknown>;
  result?: unknown;
}

export interface StepCompleteData {
  /** Present only when the run opts into includeFinalState. */
  finalState?: unknown;
  /**
   * User-facing LLM-call total after this step. Independent of `event.stepIndex`
   * (the internal execution index used for scheduling and idempotency).
   */
  llmCalls?: number;
  phase: string;
  reason?: string;
  reasonDetail?: string;
  /**
   * On `phase: 'user_message'`: the steer user message a heterogeneous run
   * just read from its live session. Shown at once, ahead of the reply it
   * opens. Absent from older servers and for replays that delivered nothing.
   */
  steerMessage?: StreamStartParentMessage;
}

/**
 * `step_complete` carrying `phase: 'subagent_progress'` — a `callSubAgent`
 * child's running totals, emitted once per child step.
 *
 * Published onto the PARENT operation's channel, because the client opens one
 * WebSocket per operation and never subscribes to the child's. Rides
 * `step_complete` rather than a new `AgentStreamEventType` so the out-of-repo
 * gateway worker needs no change, and so older clients (which only act on
 * `phase: 'execution_complete'`) ignore it.
 *
 * Advisory only — the authoritative stats are backfilled onto the tool
 * message's `pluginState` by `completeSubAgentBridge` when the child finishes.
 */
export interface SubAgentProgressData extends StepCompleteData {
  model?: string;
  phase: 'subagent_progress';
  /** The parked parent's placeholder tool message these stats belong to. */
  toolMessageId: string;
  totalCost?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalTokens?: number;
  totalToolCalls?: number;
}

/**
 * A heterogeneous CLI lease renewal carried by `step_complete` while the
 * underlying process is alive but has no user-visible output. It deliberately
 * uses a phase instead of a new event type so the out-of-repo gateway worker
 * can treat the stream write as activity without a coordinated protocol
 * rollout. UI and persistence consumers ignore this advisory event.
 */
export interface OperationHeartbeatData extends StepCompleteData {
  phase: 'operation_heartbeat';
}

/**
 * `step_complete` carrying `phase: 'model_wait'`: the model keeps the run waiting, or no longer
 * does. The request goes on either way. It is sent once for each change, and is no step boundary:
 * a phase, like the ones above, passes older gateways and clients that do not know it.
 */
export interface ModelWaitData extends StepCompleteData {
  modelWait: ModelWaitChange;
  phase: 'model_wait';
}

/** Semantic interaction shape, independent of the legacy tool renderer id. */
export type AgentInterventionInteractionKind = 'permission' | 'plan' | 'question';

/** Producer that owns the blocked interaction. */
export type AgentInterventionProvider =
  | 'antigravity'
  | 'claude-code'
  | 'codex'
  | 'copilot'
  | 'cursor'
  | 'devin'
  | 'droid'
  | 'opencode'
  | 'qoder';

/** Whitelisted option surface that may be persisted for cold-start review. */
export interface AgentInterventionRenderOption {
  description?: string;
  /** Required for provider-owned permission/plan choices. */
  id?: string;
  label: string;
}

/** Canonical AskUserQuestion surface shared by every supported provider. */
export interface AgentInterventionRenderQuestion {
  header: string;
  multiSelect: boolean;
  options: AgentInterventionRenderOption[];
  question: string;
}

export interface AgentInterventionRenderArguments {
  questions: AgentInterventionRenderQuestion[];
}

/**
 * Producer → consumer: structured-input request the user must answer
 * directly (no tool execution involved). The producer's tool handler stays
 * blocked until a matching `agent_intervention_response` (correlated by
 * `toolCallId`) flows back, or the `deadline` is reached.
 */
export interface AgentInterventionRequestData {
  /** Tool API name (e.g. `'askUserQuestion'`). */
  apiName: string;
  /** JSON-encoded payload the UI renders (e.g. `{ questions: [...] }`). */
  arguments: string;
  /** Unix-ms wall-clock at which the producer will give up waiting. */
  deadline: number;
  /** Tool plugin identifier (e.g. `'claude-code'`). */
  identifier: string;
  /**
   * Semantic interaction shape. Optional only for older wire producers; all
   * current producers stamp it explicitly so consumers never infer behavior
   * from `identifier`.
   */
  interactionKind?: AgentInterventionInteractionKind;
  /**
   * Agent provider that owns the blocked request. Optional for backward wire
   * compatibility; current producers always include it.
   */
  provider?: AgentInterventionProvider;
  /** Correlation key. Stable for the lifetime of the intervention. */
  toolCallId: string;
}

/**
 * Consumer → producer: the user's answer to a prior intervention request.
 * Either `result` (success) or `cancelled: true` (timeout / user cancel).
 */
export interface AgentInterventionResponseData {
  /** Set when the user cancelled or the deadline elapsed. */
  cancelled?: boolean;
  /** When `cancelled`, optional reason for telemetry/logging. */
  cancelReason?: 'timeout' | 'user_cancelled' | 'session_ended';
  /** True only on the producer's post-resolution echo (durable ACK boundary). */
  producerAck?: boolean;
  /**
   * Client-minted idempotency key. Present on user-driven responses and echoed
   * unchanged by the producer so durable storage can cross the ACK boundary.
   */
  resolutionRequestId?: string;
  /** User-supplied answer (JSON-serializable). Absent when cancelled. */
  result?: unknown;
  toolCallId: string;
}

/**
 * Server → Client: request the client to execute a tool locally and return the result.
 */
export interface ToolExecuteData {
  /** Agent currently running the tool. */
  agentId?: string | null;
  /** Tool function name (e.g. "readFile"). */
  apiName: string;
  /** JSON-encoded argument string as returned by the LLM. */
  arguments: string;
  /** Assistant message that carries this tool call. */
  assistantMessageId?: string;
  /** Current page document ID for page-scoped conversations. */
  documentId?: string | null;
  /** Per-invocation deadline. Server caps against its own function budget. */
  executionTimeoutMs: number;
  /** Group chat ID, when the run belongs to a group conversation. */
  groupId?: string | null;
  /** Tool plugin identifier (e.g. "local-system"). */
  identifier: string;
  /** Root server-side runtime operation ID for this assistant run. */
  rootOperationId?: string;
  /** Conversation scope captured by the server runtime. */
  scope?: string | null;
  /** Source user message ID for tools that need the current turn. */
  sourceMessageId?: string | null;
  /** Current task identifier or database id when task-scoped. */
  taskId?: string | null;
  /** Current thread ID when thread-scoped. */
  threadId?: string | null;
  /** Unique tool call id; used as the correlation key for the returned result. */
  toolCallId: string;
  /** Tool result message id, when the server created it before dispatch. */
  toolMessageId?: string;
  /** Current topic ID. */
  topicId?: string | null;
}

/** Deadlines a relayed LLM attempt runs under, in milliseconds. */
export interface LlmRelayDeadlines {
  /** From dispatch until the first uploaded batch (an empty batch counts). */
  claimMs: number;
  /**
   * From the first batch until the first non-empty chunk (model cold start). Starts over
   * whenever the client reports that the provider is alive (`providerAlive`).
   */
  firstChunkMs: number;
  /** Longest gap between two batches; idle executors send an empty batch as heartbeat. */
  idleMs: number;
  /** Whole attempt, dispatch included. The client should stop a little earlier. */
  totalMs: number;
}

/**
 * Model-runtime method a relayed call runs on the device. `chat` streams the
 * normalized protocol chunks; `generateObject` and `models` upload their
 * return value as JSON text split into `result_part` chunks; `pullModel`
 * uploads the provider's raw progress stream as `progress` chunks (text).
 */
export type LlmRelayMethod = 'chat' | 'generateObject' | 'models' | 'pullModel';

/**
 * Server → Client (`llm_execute`): run one LLM attempt locally and stream its
 * normalized protocol chunks back. Carries no messages and no credentials: the
 * request body is fetched from `GET /api/agent/llm-relay/:callId/payload`, and
 * the client uses its own provider configuration.
 */
export interface LlmExecuteData {
  /** Assistant message the attempt streams into, for local optimistic rendering. */
  assistantMessageId?: string;
  attempt: number;
  /** Idempotency key of this attempt: `${operationId}:${stepIndex}:${attempt}`. */
  callId: string;
  deadlines: LlmRelayDeadlines;
  /**
   * Capability for the relay endpoints of this call (payload + chunk upload),
   * sent as the `x-llm-relay-lease` header. Expires with the attempt.
   */
  leaseToken: string;
  /** Runtime method to call; absent ⇒ `chat` (servers before one-shot relay). */
  method?: LlmRelayMethod;
  model: string;
  operationId: string;
  /**
   * Client that started the run (`host.llmExecutor.clientId`). It executes;
   * other clients only take over when it is gone. The first batch to arrive
   * claims the call, later claimants get 409.
   */
  preferredClientId?: string;
  /** Provider id, for the client's own key vault / endpoint lookup. */
  provider: string;
  /** SDK the provider speaks (`sdkType` for custom providers). */
  runtimeProvider: string;
  stepIndex: number;
}

/** Server → Client (`llm_cancel`): stop the relayed attempt and upload a final `aborted` batch. */
export interface LlmCancelData {
  callId: string;
  reason: 'interrupted' | 'timeout' | 'superseded' | 'error';
}

/** Client → Server: one batch of a relayed attempt's output. */
export interface LlmRelayBatch {
  /** Sorted, gap-free per call starting at 1; the server dedupes and reorders by it. */
  chunks: Array<{ data: unknown; id?: string; type: string }>;
  /** Uploading client; the first batch claims the call for it. */
  clientId: string;
  /** Last batch of the attempt. */
  final?: {
    error?: unknown;
    reason: 'aborted' | 'done' | 'error';
  };
  /**
   * On an empty batch: the provider sent something since the last batch, though no output, such
   * as a comment in its stream. Clients from before it existed never say so.
   */
  providerAlive?: boolean;
  seq: number;
}

/** Server → Client reply to an uploaded batch. */
export interface LlmRelayBatchAck {
  ackSeq: number;
  /** The server no longer wants this attempt (stopped, timed out, superseded): abort now. */
  cancel?: boolean;
}

// ─── WebSocket Protocol Messages ───

// Client → Server
export interface AuthMessage {
  /**
   * This page's client id. The gateway delivers `llm_execute` to the client
   * that started the run (`preferredClientId`); older gateways ignore it.
   */
  clientId?: string;
  token: string;
  type: 'auth';
}

export interface ResumeMessage {
  lastEventId: string;
  type: 'resume';
  /**
   * Opt into the authoritative `resume_complete` reply. Set by
   * this client so a current gateway hands back the stored session status;
   * legacy gateways ignore it and replay only.
   */
  wantStatus?: boolean;
}

export interface HeartbeatMessage {
  type: 'heartbeat';
}

/**
 * Client → Server: tool execution result, correlated by toolCallId.
 */
export interface ToolResultMessage {
  content: string | null;
  error?: {
    /** Structured diagnostics (error codes, upstream status), kept opaque like `state`. */
    body?: any;
    message: string;
    type?: string;
  };
  state?: any;
  success: boolean;
  toolCallId: string;
  type: 'tool_result';
  /**
   * In-memory relay of the client-side Work registration intent (a
   * `WorkRegistrationIntent`, kept opaque here to preserve this package's
   * zero-`@lobechat` dependency surface — mirrors how `state` is typed). The
   * server registers the Work version from it and NEVER persists it with the
   * tool message.
   */
  workRegistration?: any;
}

/**
 * The gateway also accepts an `interrupt` frame, but its op DO ignores it and
 * a stop needs server-side work the socket cannot do (cancelling device/hetero
 * processes, settling the operation and topic rows). Cancellation therefore
 * goes through `aiAgent.interruptTask`, and no client here ever sends one.
 */
export type ClientMessage = AuthMessage | HeartbeatMessage | ResumeMessage | ToolResultMessage;

// Server → Client
export interface AuthSuccessMessage {
  type: 'auth_success';
}

export interface AuthFailedMessage {
  reason: string;
  type: 'auth_failed';
}

/**
 * Server → Client: token expired (e.g. JWT past `exp`) but the operation is
 * still alive on the server. The server keeps the WebSocket open so the
 * client can refresh its token and re-send `auth` without rebuilding the
 * connection. Treat this as recoverable, NOT terminal — `auth_failed` remains
 * the terminal "this op no longer exists / token is bogus" signal.
 */
export interface AuthExpiredMessage {
  type: 'auth_expired';
}

export interface AgentEventMessage {
  event: AgentStreamEvent;
  id?: string;
  type: 'agent_event';
}

export interface HeartbeatAckMessage {
  type: 'heartbeat_ack';
}

export interface SessionCompleteMessage {
  type: 'session_complete';
}

/**
 * Authoritative session status. Mirrors the gateway DO's `SessionStatus`.
 */
export type SessionStatus =
  'running' | 'waiting_input' | 'waiting_confirmation' | 'completed' | 'error' | 'interrupted';

export type TerminalSessionStatus = Extract<SessionStatus, 'completed' | 'error' | 'interrupted'>;

/**
 * Provenance for a terminal session signal emitted by AgentStreamClient (v1)
 * or a mux `OperationSubscription` (v2). v1 only ever emits the first two.
 */
export type AgentStreamSessionCompletion =
  | {
      source: 'raw_session_complete';
    }
  | {
      source: 'resume_status';
      status: TerminalSessionStatus;
    }
  /** v2: this op's own `agent_runtime_end` / `error` agent event. */
  | {
      source: 'agent_event';
    }
  /** v2: hub `status_change` carrying a terminal status (e.g. watchdog). */
  | {
      source: 'status_change';
      status: TerminalSessionStatus;
    };

/**
 * Server → Client: sent right after a `resume` replay, carrying the DO's
 * authoritative `status` from storage. Because the DO's in-memory event buffer
 * is wiped by hibernation, an empty replay is ambiguous — the run may still be
 * alive. This message resolves that ambiguity so the client never guesses
 * "completed" from silence (which would clear the shared `runningOperation` and
 * cancel the run on every device).
 */
export interface ResumeCompleteMessage {
  status: SessionStatus;
  type: 'resume_complete';
}

export type ServerMessage =
  | AgentEventMessage
  | AuthExpiredMessage
  | AuthFailedMessage
  | AuthSuccessMessage
  | HeartbeatAckMessage
  | ResumeCompleteMessage
  | SessionCompleteMessage;

// ─── Connection Status ───

export type ConnectionStatus =
  'authenticating' | 'connected' | 'connecting' | 'disconnected' | 'reconnecting';

// ─── Client Events ───

export interface AgentStreamClientEvents {
  agent_event: (event: AgentStreamEvent) => void;
  /**
   * JWT expired but the server kept the socket open. Listener should refresh
   * the token, call `updateToken()`, then `reconnect()`. Until that happens
   * the socket is connected but unauthenticated — no events will arrive.
   */
  auth_expired: () => void;
  auth_failed: (reason: string) => void;
  connected: () => void;
  disconnected: () => void;
  error: (error: Error) => void;
  reconnecting: (delay: number) => void;
  session_complete: (completion: AgentStreamSessionCompletion) => void;
  status_changed: (status: ConnectionStatus) => void;
}

// ─── Client Options ───

export interface AgentStreamClientOptions {
  /** Auto-reconnect with lastEventId resume (default: true) */
  autoReconnect?: boolean;
  /**
   * This page's client id, sent with `auth` so the gateway can route
   * client-targeted events (`llm_execute`) to it. Absent ⇒ not sent.
   */
  clientId?: string;
  /** Gateway WebSocket URL base (e.g. https://gateway.lobehub.com) */
  gatewayUrl: string;
  /**
   * Last event id this operation has already applied, when the stream is being
   * picked up from another transport (the v1 fallback after the multiplexed
   * socket gave up). Both protocols read ids from the same per-operation
   * sequence, so the first `resume` replays only what came after it — events
   * the client already consumed, `tool_execute` included, are not delivered
   * twice. Absent ⇒ replay from the beginning.
   */
  lastEventId?: string;
  /** Operation ID to subscribe to */
  operationId: string;
  /**
   * Enable resume buffering on first connect (default: false).
   * When true, events are buffered and deduplicated after the resume replay
   * completes, preventing out-of-order display during page-reload reconnect.
   * Only set this for reconnection scenarios, not for new operations.
   */
  resumeOnConnect?: boolean;
  /** Auth token */
  token: string;
}
