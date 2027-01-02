import {
  type AgentRunLlmExecutor,
  type AgentRuntimeContext,
  type AgentRunToolChoice,
  type AgentState,
} from '@lobechat/agent-runtime';
import type {
  AgentGroupConfig,
  BotPlatformContext,
  LobeToolManifest,
  OperationSkillSet,
  ProjectInstructionFile,
  ToolExecutor,
  ToolSource,
} from '@lobechat/context-engine';
import type {
  AgentRunInitRequest,
  AgentShareVisitorContext,
  ChatTopicBotContext,
  EvalConnectorSnapshots,
  EvalMemoryReference,
  EvalToolForwardingConfig,
  ExpertiseContextSnapshot,
  FrozenCredentialFacts,
  LobeAgentChatConfig,
  RunEngineNote,
  RuntimeAdditionalContextFragment,
  UIChatMessage,
  UserInterventionConfig,
} from '@lobechat/types';
import type { SearchDecision } from 'model-bank';

import type { MessageRowCache } from '@/database/models/message';
import type { ExecutionPlan } from '@/helpers/executionTarget';
import type {
  EvalContext,
  ServerUserMemoryConfig,
} from '@/server/modules/Mecha/ContextEngineering/types';
import type { AgentSignalOperationMarker } from '@/server/services/agentSignal/operationMarker';
import type { DeviceAccessReason } from '@/server/services/aiAgent/deviceAccessPolicy';
import type { WebhookRouteGrant } from '@/server/services/inboundWebhook/routeGrant';

import { type AgentHook } from './hooks/types';

// ==================== Operation Tool Set ====================

export interface OperationToolSet {
  /** Tool IDs that may be restored from historical explicit activations for this run. */
  activatableToolIds?: string[];
  /** Full manifests of tools this run starts narrowed; see the context-engine `OperationToolSet`. */
  deferredManifestMap?: Record<string, LobeToolManifest>;
  enabledToolIds?: string[];
  executorMap?: Record<string, ToolExecutor>;
  /** Tools the run granted itself; see the context-engine `OperationToolSet`. */
  grantedToolIds?: string[];
  manifestMap: Record<string, LobeToolManifest>;
  sourceMap?: Record<string, ToolSource>;
  tools?: any[];
}

// ==================== Step Lifecycle Callbacks ====================

/**
 * Step execution lifecycle callbacks
 * Used to inject custom logic at different stages of step execution
 */
export interface StepPresentationData {
  /** LLM text output (undefined if this was a tool step) */
  content?: string;
  /** This step's execution time in ms */
  executionTimeMs: number;
  /** LLM reasoning / thinking content (undefined if none) */
  reasoning?: string;
  /** This step's cost (LLM steps only) */
  stepCost?: number;
  /** This step's input tokens (LLM steps only) */
  stepInputTokens?: number;
  /** This step's output tokens (LLM steps only) */
  stepOutputTokens?: number;
  /** This step's total tokens (LLM steps only) */
  stepTotalTokens?: number;
  /** What this step executed */
  stepType: 'call_llm' | 'call_tool';
  /** true = next step is LLM thinking; false = next step is tool execution */
  thinking: boolean;
  /** Tools the LLM decided to call (undefined if no tool calls) */
  toolsCalling?: Array<{ apiName: string; arguments?: string; id?: string; identifier: string }>;
  /** Results from tool execution (only for call_tool steps) */
  toolsResult?: Array<{
    apiName: string;
    identifier: string;
    isSuccess?: boolean;
    output?: string;
  }>;
  /** Cumulative total cost */
  totalCost: number;
  /** Cumulative input tokens */
  totalInputTokens: number;
  /** Cumulative output tokens */
  totalOutputTokens: number;
  /** Total steps executed so far */
  totalSteps: number;
  /** Cumulative total tokens */
  totalTokens: number;
}

export interface StepLifecycleCallbacks {
  /**
   * Called after step execution
   */
  onAfterStep?: (
    params: StepPresentationData & {
      operationId: string;
      shouldContinue: boolean;
      state: AgentState;
      stepIndex: number;
      stepResult: any;
    },
  ) => Promise<void>;

  /**
   * Called before step execution
   */
  onBeforeStep?: (params: {
    context?: AgentRuntimeContext;
    operationId: string;
    state: AgentState;
    stepIndex: number;
  }) => Promise<void>;

  /**
   * Called when operation completes (status changes to done/error/interrupted)
   */
  onComplete?: (params: {
    finalState: AgentState;
    operationId: string;
    reason: StepCompletionReason;
  }) => Promise<void>;
}

/**
 * Step completion reason
 */
export type StepCompletionReason =
  | 'done'
  | 'error'
  | 'interrupted'
  | 'max_steps'
  | 'cost_limit'
  | 'tool_call_repeat_limit'
  | 'tool_name_unresolved'
  | 'waiting_for_human'
  | 'waiting_for_async_tool'
  | 'waiting_for_client';

// ==================== Execution Params ====================

/**
 * The protocol v2 message patch of a step that continues inline, left
 * unpublished so the next step's entry read can be its "after" side. Lives
 * only in the invocation's memory; whoever ends up holding it must publish it
 * before the client hears of the next step.
 */
export interface DeferredMessagePatch {
  /** The step's entry read: the patch's "before" side. */
  before: UIChatMessage[];
  /** Conversation the step read; see `stepMessagesScopeKey`. */
  scopeKey: string;
  /** State the step ended with, to read the "after" side when no entry read takes over. */
  state: AgentState;
  /** Step the patch belongs to. */
  stepIndex: number;
}

export interface AgentExecutionParams {
  approvedToolCall?: any;
  /**
   * 1-based attempt number carried by a `verifyAsyncToolBarrier` re-check so the
   * bounded watchdog can back off and stop after a fixed number of tries. Absent
   * (treated as attempt 1) on the first re-check armed by a completion bridge.
   */
  asyncToolVerifyAttempt?: number;
  /**
   * Expiry check of a `waiting_for_client` park, carrying the park's
   * `parkedAt`. Scheduled when the run parks; ends the run with an actionable
   * error if it is still parked on that same wait. Runs without the step lock.
   */
  clientLlmWaitExpired?: string;
  context?: AgentRuntimeContext;
  /**
   * The previous inline step's message patch. This step publishes it from its
   * own entry read, before `step_start`. Set only by the inline step loop.
   */
  deferredMessagePatch?: DeferredMessagePatch;
  externalRetryCount?: number;
  /**
   * Finish (rather than resume) a `waiting_for_async_tool` supervisor op after
   * its group members have completed. Used by `skipCallSupervisor` / delegate in
   * group orchestration: the orchestration ends without another supervisor LLM
   * turn. Scheduled by the group-action member barrier via
   * `tryResumeParentFromAsyncTool({ onComplete: 'finish' })`.
   */
  finishAfterAsyncTool?: boolean;
  /**
   * Watchdog payload to enforce a group member's timeout: when the member op
   * hasn't reached a terminal state by its deadline, interrupt it and bridge a
   * `timeout` completion so the parked supervisor resumes/finishes instead of
   * waiting forever. Scheduled by `scheduleGroupMemberTimeout` after the member
   * op is forked.
   */
  groupMemberTimeout?: GroupMemberTimeoutParams;
  humanInput?: any;
  /**
   * Run the next step in this same invocation instead of publishing it to the
   * queue. When set and the operation wants to continue, `executeStep` returns
   * a `continuation` and leaves `nextStepScheduled` false — the caller decides
   * whether to loop or hand the continuation back to the queue.
   */
  inlineContinuation?: boolean;
  /**
   * 1-based attempt number carried by a re-delivery that a previous attempt
   * re-queued after losing the operation lock. Lets the bounded backoff stop
   * after a fixed number of tries instead of re-queueing forever. Absent
   * (treated as attempt 0) on the original delivery.
   */
  lockRetryAttempt?: number;
  /**
   * Message bodies kept between the steps of one invocation, so a step downloads
   * only what the previous one changed. Passed by the inline step loop, which
   * owns it.
   */
  messageRowCache?: MessageRowCache;
  operationId: string;
  /**
   * This invocation ran the previous step and still holds the operation lock
   * (`retainStepLock`), so the entry may refresh the operation lease before
   * claiming: a refreshed lease also proves the durable row is still running.
   */
  ownsStepLock?: boolean;
  /**
   * Whether a rejection should resume execution by treating the rejected tool
   * content as user input (maps to client `rejectAndContinueToolCalling`).
   * When false or unset, a rejection halts the operation.
   */
  rejectAndContinue?: boolean;
  rejectionReason?: string;
  /**
   * Resume a `waiting_for_async_tool` op after its deferred tools (e.g. server
   * sub-agents) have all delivered results. Scheduled by the completion bridge
   * via `tryResumeParentFromAsyncTool`.
   */
  resumeAsyncTool?: boolean;
  /**
   * Continue a run parked in `waiting_for_client`: replay the parked LLM call
   * now that a client asked to run it. Scheduled by `resumeFromClientLlmWait`.
   */
  resumeClientLlm?: boolean;
  /**
   * Keep the operation lock held after this step returns. Used by the inline
   * step loop so the lock spans the whole invocation rather than being dropped
   * and re-claimed at every boundary — the caller becomes responsible for
   * releasing it via `releaseOperationLock`.
   */
  retainStepLock?: boolean;
  stepIndex: number;
  /**
   * Reuse an existing lock owner instead of minting one per step. The inline
   * step loop passes a single owner for the whole invocation so every iteration
   * re-enters the same lock.
   */
  stepLockOwner?: string;
  /**
   * Watchdog payload that enforces a `callSubAgent` child's `timeout`: when the
   * child has not reached a terminal state by its deadline, interrupt it and
   * bridge a `timeout` result to the parent. Scheduled by
   * `scheduleSubAgentTimeout` once the child op is started.
   */
  subAgentTimeout?: SubAgentTimeoutParams;
  /** ID of the pending tool message targeted by the intervention. */
  toolMessageId?: string;
  /**
   * Watchdog re-check for a parked `waiting_for_async_tool` op: re-runs the
   * resume barrier + CAS without claiming the step lock or executing a step.
   * A no-op when the op already resumed. While the barrier is still unsatisfied
   * it re-arms the next check with exponential backoff (see
   * `asyncToolVerifyAttempt`) up to a bounded number of attempts, so a transient
   * miss is retried rather than permanently stranding the parent. First armed by
   * `tryResumeParentFromAsyncTool` when a sub-agent completion found the parent
   * not yet resumable (covers the child-finishes-before-parent-parks race and
   * transient barrier failures).
   */
  verifyAsyncToolBarrier?: boolean;
}

/**
 * A next step that was computed but deliberately not published, because the
 * caller asked for `inlineContinuation`. Carries everything `scheduleMessage`
 * needs so the caller can still hand it to the queue when it runs out of
 * invocation budget.
 */
export interface AgentStepContinuation {
  context: AgentRuntimeContext;
  delay: number;
  operationId: string;
  priority: 'high' | 'low' | 'normal';
  retries?: number;
  retryDelay?: string;
  stepIndex: number;
}

export interface AgentExecutionResult {
  /**
   * Present only when `inlineContinuation` was requested and the operation has
   * a next step ready to run now. Absent for every terminal outcome and for
   * every park (waiting_for_human, pending approval, async-tool wait), so an
   * inline loop can simply stop when it is missing.
   */
  continuation?: AgentStepContinuation;
  /**
   * This step's unpublished message patch, present only alongside
   * `continuation`. The inline loop passes it to the next step, or to
   * `scheduleContinuation` when it hands the step back to the queue.
   */
  deferredMessagePatch?: DeferredMessagePatch;
  /**
   * When true, the step was already being executed by another instance (lock conflict).
   * Stale duplicates are handled before returning this; callers should keep
   * this response retryable so fresh deliveries can run after the lock clears.
   */
  locked?: boolean;
  /**
   * Set alongside `locked` when this delivery re-queued itself for a later
   * attempt. The caller should ACK (2xx) rather than returning a retryable
   * status: the redelivery is already scheduled, so letting the queue retry on
   * top of it only amplifies the conflict and burns the retry budget.
   */
  lockRescheduled?: boolean;
  nextStepScheduled: boolean;
  state: any;
  stepResult?: any;
  success: boolean;
}

/**
 * Params for the sub-agent completion bridge — see
 * `AgentRuntimeService.completeSubAgentBridge`.
 */
export interface SubAgentBridgeParams {
  /**
   * Failure reason known to the caller but absent from the child's stored
   * state — set when the watchdog abandoned the child, whose coordinator state
   * was never marked errored.
   */
  errorMessage?: string;
  /** Child op's final state — passed in local mode; loaded from the coordinator otherwise. */
  finalState?: AgentState;
  /** Child (sub-agent) operation ID. */
  operationId: string;
  parentOperationId: string;
  reason: string;
  threadId: string;
  /** The parent's placeholder `role: 'tool'` message to backfill. */
  toolMessageId: string;
}

// ==================== Group Orchestration (call agent member) ====================

/** Whether a group member runs in the shared group session or an isolated thread. */
export type GroupActionMemberMode = 'in_group' | 'isolated';

/** Whether the supervisor resumes or finishes once all members complete. */
export type GroupActionOnComplete = 'resume' | 'finish';

/**
 * Params for the group-action member completion bridge — see
 * `AgentRuntimeService.completeGroupActionMember`. Mirrors the sub-agent bridge
 * but enforces a K=N member barrier: each member backfills its own anchor, and
 * the supervisor's group tool message is only backfilled (which satisfies the
 * parked op's barrier) once every member's anchor is fulfilled.
 */
export interface GroupActionMemberBridgeParams {
  /**
   * The per-member anchor `role: 'tool'` message to backfill. Equals
   * `groupToolMessageId` when `expectedMembers === 1` (single-member actions
   * collapse the anchor onto the group tool call itself).
   */
  anchorMessageId: string;
  /** Member deadline (epoch ms), carried for approval continuations. */
  deadlineAt?: number;
  /** Total members forked under this group tool call — the K=N barrier target. */
  expectedMembers: number;
  /** Child member op's final state — passed in local mode; loaded otherwise. */
  finalState?: AgentState;
  /** The supervisor's parked group-management tool message (`tool_call_id` = call id). */
  groupToolMessageId: string;
  /** in_group → backfill a short note; isolated → backfill the member's final answer. */
  mode: GroupActionMemberMode;
  /** Resume the supervisor LLM, or finish the orchestration (skipCallSupervisor/delegate). */
  onComplete: GroupActionOnComplete;
  /** Child (member) operation ID. */
  operationId: string;
  parentOperationId: string;
  reason: string;
  /** Isolation thread id (isolated mode only). */
  threadId?: string;
}

/**
 * Watchdog payload that enforces a group member's timeout. Scheduled after an
 * isolated member op is forked; when it fires, if the member op hasn't reached a
 * terminal state it is interrupted and a `timeout` completion is bridged so the
 * parked supervisor resumes/finishes (satisfying the K=N barrier) instead of
 * waiting indefinitely.
 */
export interface GroupMemberTimeoutParams {
  anchorMessageId: string;
  expectedMembers: number;
  groupToolMessageId: string;
  /** The forked member operation id whose deadline this enforces. */
  memberOperationId: string;
  mode: GroupActionMemberMode;
  onComplete: GroupActionOnComplete;
  parentOperationId: string;
}

/**
 * Watchdog payload that enforces a `callSubAgent` child's deadline. Carries the
 * same ids as the child's `sub-agent-bridge` hook, so a fired watchdog can
 * report the timeout through `completeSubAgentBridge` exactly as the child's
 * own completion would.
 */
export interface SubAgentTimeoutParams {
  /** The child (sub-agent) operation whose deadline this enforces. */
  operationId: string;
  parentOperationId: string;
  threadId: string;
  /** The timeout the child ran under, in ms — named in the parent's result. */
  timeoutMs: number;
  /** The parent's placeholder tool message the bridge backfills. */
  toolMessageId: string;
}

/**
 * Params handed to the {@link AgentRuntimeDelegate.execGroupMember} callback —
 * fork one group member (in-group or isolated) under a group-management tool
 * call, installing the group-action member completion bridge.
 */
export interface ExecGroupMemberParams {
  /** Member agent id. */
  agentId: string;
  /** Per-member anchor message id the bridge backfills. */
  anchorMessageId: string;
  /**
   * The IM sender of the supervisor run (bot-started runs only). Members work
   * for the same person, so they resolve device access the same way.
   */
  botContext?: ChatTopicBotContext;
  /** Disable tools for this member (broadcast — voice opinions only). */
  disableTools?: boolean;
  /** K=N barrier target stored on the group tool message. */
  expectedMembers: number;
  /** Group id. */
  groupId: string;
  /** Supervisor's group-management tool message id (the parked tool call). */
  groupToolMessageId: string;
  /** Optional supervisor instruction guiding the member's response. */
  instruction?: string;
  /** in_group (non-isolated group session) or isolated (own thread). */
  mode: GroupActionMemberMode;
  /** Resume or finish the supervisor once all members complete. */
  onComplete: GroupActionOnComplete;
  /** Parent (supervisor) operation id. */
  parentOperationId: string;
  /**
   * Supervisor ASSISTANT message id that owns the group-management tool call.
   * In-group council members parent their response to THIS message — so the
   * member assistants are siblings of the council tool under the supervisor
   * turn and the renderer groups them into one council — while the per-member
   * anchors stay under `groupToolMessageId` for the K=N barrier.
   */
  supervisorMessageId?: string;
  /** Per-member timeout (ms), isolated mode. */
  timeout?: number;
  /** Name of the member's thread, isolated mode. Defaults to the start of the instruction. */
  title?: string;
  /** Group topic id. */
  topicId: string;
  /**
   * The supervisor run's approval policy. Members answer to the same mode the
   * user picked for the turn, so a `humanIntervention: 'required'` tool still
   * asks for approval when a member calls it. Falls back to headless only when
   * the supervisor carries none.
   */
  userInterventionConfig?: UserInterventionConfig;
}

export interface ExecGroupMemberResult {
  error?: string;
  /** Forked member operation id (when started). */
  operationId?: string;
  /** Whether the member op was forked. */
  started: boolean;
  /** Isolation thread id (isolated mode only). */
  threadId?: string;
}

export interface OperationCreationParams {
  acceptsArtboardWorks?: boolean;
  /**
   * The client starting this run renders `file` Works (declared via
   * `aiAgent.execAgent`'s `streamFeatures`). Stored on
   * `state.host.acceptsFileWorks`; a group member run streaming on its
   * supervisor's channel inherits the supervisor's when it declares none.
   */
  acceptsFileWorks?: boolean;
  /**
   * The client starting this run renders structured recovery cards for failed
   * image-generation tool results (`image_tool_error_card` stream feature).
   * Stored on `state.host.acceptsImageToolErrorCard`; a group member run
   * inherits its supervisor's declaration when it declares none.
   */
  acceptsImageToolErrorCard?: boolean;
  /**
   * The client starting this run handles `member_runtime_end` (declared via
   * `aiAgent.execAgent`'s `streamFeatures`). Persisted on the op's metadata so
   * the Gateway stream notifier renames the group member terminals it mirrors
   * onto this op's channel only for a client that recognizes the new event.
   */
  acceptsMemberRuntimeEnd?: boolean;
  activeDeviceId?: string;
  /**
   * Principal pool the routed `activeDeviceId` lives in. `personal` when a
   * workspace run was routed to the caller's own device via a per-user
   * `local` override — device runtimes must then address it through the
   * personal `(userId, deviceId)` pool instead of the `workspace:<id>` pool.
   */
  activeDeviceScope?: 'personal' | 'workspace';
  /** Caller-attached context rendered into every step; see `AgentState.additionalContexts`. */
  additionalContexts?: RuntimeAdditionalContextFragment[];
  agentConfig?: any;
  /**
   * Multi-agent group (or bot-conversation fallback) context, resolved once at
   * op creation and forwarded into `state.world.group`. The per-step
   * context engine reads it back to inject the participant roster (with real
   * `agt_*` IDs) — no per-step DB lookup, mirroring `botContext`.
   */
  agentGroup?: AgentGroupConfig;
  /**
   * Shared-agent visitor marker. Persisted to
   * `state.principal.actor.shareVisitor` so every later step can re-derive the
   * share's restrictions without re-reading the share, and so
   * `AgentRuntimeService.executeStep` can re-prove the run's authorization at
   * each step boundary.
   */
  agentShareVisitor?: AgentShareVisitorContext;
  appContext: {
    agentId?: string;
    /**
     * Run-scoped Agent Signal marker. Stamped at dispatch for background
     * self-iteration / memory runs; lands in `state.origin.signal` and is
     * read on the completion path to project receipts.
     */
    agentSignal?: AgentSignalOperationMarker;
    apiKeyId?: string;
    /** OAuth client whose token started the run; server-derived, never client input. */
    oauthClientId?: string;
    /** Assistant row the run streams into, stored on `state.origin.assistantMessageId`. */
    assistantMessageId?: string;
    /**
     * Client IP of the originating request. Spread onto `state.principal.audit.clientIp`
     * so downstream LLM-call metadata can carry it for auditing and spend
     * attribution.
     */
    clientIp?: string;
    defaultTaskAssigneeAgentId?: string;
    documentId?: string | null;
    editingAgentId?: string;
    editingGroupId?: string;
    /** Why the run has its engine, stored on `state.origin.engineNote`. */
    engineNote?: RunEngineNote;
    groupId?: string | null;
    isSubAgent?: boolean;
    /**
     * Group orchestration role, stored on `state.origin.lineage.orchestrationRole`.
     * Lets the inactivity-watchdog abandon path tell an isolated group member
     * (`'member'`, resumed via the group K=N bridge) apart from a genuine
     * callSubAgent child (which shares `isSubAgent: true`).
     */
    orchestrationRole?: 'supervisor' | 'member';
    /** Project the run belongs to, stored on `state.origin.projectId`. */
    projectId?: string;
    scope?: string | null;
    /** Conversation/session locator used to rebuild an authenticated Review route. */
    sessionId?: string;
    /** Source user message ID used for same-turn Agent Signal procedure suppression. */
    sourceMessageId?: string;
    /**
     * Live-progress anchor for a `callSubAgent` child, stored on
     * `state.origin.lineage.progressAnchor`.
     *
     * The child runs on its own operationId, but the client only ever subscribes
     * to the PARENT's gateway channel — which stays open across the sub-agent run
     * because `waiting_for_async_tool` is excluded from `STREAM_END_STATUSES`.
     * So the child's step loop publishes its running totals onto the parent's
     * channel, addressed at the placeholder tool message by `toolMessageId`.
     * Without this the client sees nothing until `completeSubAgentBridge`
     * backfills `pluginState` at the very end.
     */
    subAgentProgress?: { parentOperationId: string; toolMessageId: string };
    taskId?: string;
    threadId?: string | null;
    topicId?: string | null;
    trigger?: string;
    /**
     * User agent of the originating request. Spread onto
     * `state.principal.audit.userAgent` so downstream LLM-call metadata can carry it for
     * auditing and spend attribution.
     */
    userAgent?: string;
  };
  /** Library skills the agent set to `auto`, kept on `state.world` for the skill pool. */
  autoSkillIds?: string[];
  autoStart?: boolean;
  /**
   * Sender/owner identity for bot-originated runs. Forwarded into
   * `state.principal.actor.bot` so device-tool dispatch can audit who
   * triggered the call. `undefined` for first-party (web/desktop) callers.
   */
  botContext?: ChatTopicBotContext;
  /** Bot platform context for injecting platform capabilities (e.g. markdown support) */
  botPlatformContext?: BotPlatformContext;
  /**
   * Wire protocol the client that started this run speaks; `2` lets the run
   * deliver message revisions instead of whole `uiMessages` snapshots. Absent ⇒ 1.
   */
  clientProtocol?: 1 | 2;
  /**
   * Borrowed-connector attribution, resolved once during tool discovery. Run
   * context for the context engine to inject — see `expertise`.
   */
  connectorOwnershipNote?: string;
  /**
   * The parked operation this one carries on after a person approved, rejected
   * or answered. Only links the two as one run for measuring its time.
   */
  continuesOperationId?: string;
  /**
   * Device-access policy decision computed once per turn by
   * `resolveDeviceAccessPolicy`. Forwarded into `state.principal.policy.deviceAccess`
   * so the dispatch site can include `reason` in the audit entry without
   * re-deriving it.
   */
  deviceAccessPolicy?: { canUseDevice: boolean; reason: DeviceAccessReason };
  /** Device system info for placeholder variable replacement in Local System systemRole */
  deviceSystemInfo?: Record<string, string>;
  /** Tri-state disabled plugin identifiers, kept on `state.world` for the context rules. */
  disabledPluginIds?: string[];
  /** Discord context for injecting channel/guild info into agent system message */
  discordContext?: any;
  /** Whether ContextEngine may inject the operation expertise snapshot. */
  enableExpertise?: boolean;
  /** Evaluation prompt data consumed by Context Engine. */
  evalContext?: EvalContext;
  /** Evaluation execution controls consumed by Agent Runtime. */
  evalRuntime?: EvalRuntimeContext;
  /**
   * Resolved execution plan for the run (see `resolveExecutionPlan`).
   * Forwarded into `state.plan.execution` so step-level layers (the
   * `call_llm` device-tool injection) consume the plan instead of re-deriving
   * device capability from raw config.
   */
  executionPlan?: ExecutionPlan;
  /** Immutable expertise resolved once before the operation is persisted. */
  expertise?: ExpertiseContextSnapshot;
  /**
   * External lifecycle hooks
   * Registered once, auto-adapt to local (in-memory) or production (webhook) mode
   */
  hooks?: AgentHook[];
  /** Opt into runtime state snapshots on step_complete events. Defaults to false. */
  includeFinalState?: boolean;
  initialContext: AgentRuntimeContext;
  /** Initial LLM-call count offset for resumed operations (accumulated from previous runs) */
  initialLlmCalls?: number;
  initialMessages?: any[];
  /** Initial step count offset for resumed operations (accumulated from previous runs) */
  initialStepCount?: number;
  /**
   * Server-authored provenance for a continuation created from a durable human
   * intervention claim. It is persisted in both agent_operations.metadata and
   * runtime state so a retry can distinguish this exact continuation from an
   * unrelated operation that happens to reuse an id. Never client-passable.
   */
  interventionResolution?: {
    resolutionRequestId: string;
    sourceOperationId: string;
    sourceToolMessageIds: string[];
  };
  /** Owner-scoped execution without owner context or any share grant. */
  isolatedVisitorUserId?: string;
  /**
   * The client that started this run can execute relayed LLM attempts
   * (`llm_execute`). Stored on `state.host.llmExecutor`; a sub-agent run
   * inherits its parent's when it declares none, relaying on the parent's
   * channel (`channelOperationId`).
   */
  llmExecutor?: AgentRunLlmExecutor;
  /** See `AgentState.maxLlmCalls`. */
  maxLlmCalls?: number;
  maxSteps?: number;
  modelRuntimeConfig?: any;
  /** Marks the source claim non-rollbackable once deterministic runtime state is durable. */
  onInterventionPrepared?: () => void;
  /** Prepare dependent records after persistence and before execution dispatch. */
  onOperationCreated?: (operationId: string) => Promise<void>;
  /** Credentials frozen for the run; see {@link FrozenCredentialFacts}. */
  operationCredentials?: FrozenCredentialFacts;
  operationId: string;
  /** Operation-level skill set for SkillResolver */
  operationSkillSet?: OperationSkillSet;
  /**
   * Operation ID of the parent run when this operation is a sub-agent
   * invocation (e.g. spawned via `execSubAgent`). Persisted to
   * `agent_operations.parent_operation_id` so analytics can join the
   * sub-tree back to its root.
   */
  parentOperationId?: string;
  /**
   * Create the operation without its init: the step-0 worker runs it from this
   * request. The init's own fields (`toolSet`, `initialMessages`, …) are then
   * ignored and `initialContext` is only the placeholder step 0 is queued with.
   */
  pendingInitRequest?: AgentRunInitRequest;
  /**
   * A project's root instruction files, collected once during operation prep.
   * Run context for the context engine to inject — see `expertise`.
   */
  projectInstructions?: ProjectInstructionFile[];
  queueRetries?: number;
  queueRetryDelay?: string;
  /**
   * `operationId` names an idle row a durable dispatcher reserved for this exact run. Start
   * must initialize that reservation or fail; it never inserts a fresh row.
   */
  reservedOperation?: boolean;
  runtimePrompt?: 'none';
  /** Search route resolved once before the operation starts. */
  searchDecision?: SearchDecision;
  /** Unnormalized stored `chatConfig` for shared-agent auto-grant resolution. */
  shareGrantChatConfig?: LobeAgentChatConfig;
  /** Abort startup before the first step is scheduled */
  signal?: AbortSignal;
  /**
   * Whether the LLM call should use streaming.
   * Defaults to true. Set to false for non-streaming scenarios (e.g., bot integrations).
   */
  stream?: boolean;
  /** Wall-clock budget in ms, stored as `state.timeLimit` with its deadline. */
  timeLimitMs?: number;
  toolChoice?: AgentRunToolChoice;
  toolSet: OperationToolSet;
  userId?: string;
  /**
   * User intervention configuration
   * Controls how tools requiring approval are handled
   * Use { approvalMode: 'headless' } for async tasks that should never wait for human approval
   */
  userInterventionConfig?: UserInterventionConfig;
  /** User memory (persona) for injection into LLM context */
  userMemory?: ServerUserMemoryConfig;
  /** User's timezone from settings (e.g. 'Asia/Shanghai') */
  userTimezone?: string;
  webhookRouteGrant?: WebhookRouteGrant;
  /**
   * Workspace ID propagated down from the originating chat/task router so
   * tool executions (createBrief / pinTask / etc.) ownership-filter to the
   * caller's workspace. Stored on `state.origin.workspaceId`.
   */
  workspaceId?: string;
}

export interface OperationCreationResult {
  autoStarted: boolean;
  messageId?: string;
  operationId: string;
  success: boolean;
}

export interface OperationStatusResult {
  currentState: {
    cost?: any;
    costLimit?: any;
    error?: string;
    interruption?: any;
    lastModified: string;
    maxSteps?: number;
    pendingHumanPrompt?: any;
    pendingHumanSelect?: any;
    pendingToolsCalling?: any;
    status: string;
    stepCount: number;
    usage?: any;
  };
  executionHistory?: any[];
  hasError: boolean;
  isActive: boolean;
  isCompleted: boolean;
  metadata: any;
  needsHumanInput: boolean;
  operationId: string;
  recentEvents?: any[];
  stats: {
    lastActiveTime: number;
    totalCost: number;
    totalMessages: number;
    totalSteps: number;
    uptime: number;
  };
}

export interface PendingInterventionsResult {
  pendingInterventions: Array<{
    lastModified: string;
    modelRuntimeConfig?: any;
    operationId: string;
    pendingHumanPrompt?: any;
    pendingHumanSelect?: any;
    pendingToolsCalling?: any[];
    status: string;
    stepCount: number;
    type: 'tool_approval' | 'human_prompt' | 'human_select';
    userId?: string;
  }>;
  timestamp: string;
  totalCount: number;
}

export interface StartExecutionParams {
  context?: AgentRuntimeContext;
  delay?: number;
  operationId: string;
  priority?: 'high' | 'normal' | 'low';
}

export interface StartExecutionResult {
  messageId?: string;
  operationId: string;
  scheduled: boolean;
  success: boolean;
}
export interface EvalRuntimeContext {
  /**
   * The only tool identifiers an attempt may see or call: what the case
   * declares (its connectors, mocked services and forwarded tools) plus the
   * runtime's own infrastructure tools. Absent when the case does not declare
   * an environment of its own (an Evaluation Lab run on a real Agent keeps the
   * Agent's tools). Enforced twice: the operation's tool set is pruned to it
   * before the first step, and a `beforeToolCall` hook refuses anything else.
   */
  allowedTools?: string[];
  /**
   * The eval attempt this run serves: one case run, or one pass@k thread of
   * it, including the sub-agents it forks. Mocks key their session on it.
   */
  attemptId?: string;
  caseId?: string;
  /** Exact connection references plus target/tool fingerprints; no credentials. */
  connectorSnapshots?: EvalConnectorSnapshots;
  /** Server-created isolated Memory scope of this trial; never taken from user input. */
  memory?: EvalMemoryReference;
  toolForwarding?: EvalToolForwardingConfig;
}
