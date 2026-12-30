import type {
  ActivatedStepSkill,
  ActivatedStepTool,
  AgentDocumentIndexSnapshot,
  AgentGroupConfig,
  BotPlatformContext,
  DiscordContext,
  EvalContext,
  OperationSkillSet,
  OperationToolSet,
  ProjectInstructionFile,
  SkillIndexSnapshot,
  ToolExecutor,
  ToolSource,
  UserMemoryConfig,
} from '@lobechat/context-engine';
import type {
  AgentRunInitRequest,
  AgentShareVisitorContext,
  AgentSignalOperationMarker,
  ChatToolPayload,
  ChatTopicBotContext,
  ContextReplayExecutionBinding,
  EvalConnectorSnapshots,
  EvalToolForwardingConfig,
  ExecutionPlan,
  ExpertiseContextSnapshot,
  FrozenCredentialFacts,
  FrozenModelFacts,
  LobeAgentChatConfig,
  LobeAgentConfig,
  RunEngineNote,
  RuntimeAdditionalContextFragment,
  SecurityBlacklistConfig,
  SerializedAgentHook,
  UserInterventionConfig,
} from '@lobechat/types';

import type { AgentInstructionRequestHumanApprove, AgentRuntimeContext } from './instruction';
import type { Cost, CostLimit, Usage } from './usage';

/**
 * The run's position in the run tree.
 */
export interface AgentRunLineage {
  /** True for any child run (callSubAgent child or isolated group member). */
  isSubAgent?: boolean;
  /**
   * Group orchestration role. Tells an isolated group member (`'member'`,
   * resumed via the group K=N bridge) apart from a genuine callSubAgent child,
   * which also carries `isSubAgent: true`.
   */
  orchestrationRole?: 'supervisor' | 'member';
  /** Operation that spawned this run, when it is a child. */
  parentOperationId?: string;
  /**
   * Live-progress anchor for a callSubAgent child. The child runs on its own
   * operation, but the client only subscribes to the parent's channel, so the
   * child's step loop publishes its running totals there, addressed at the
   * placeholder tool message.
   */
  progressAnchor?: { parentOperationId: string; toolMessageId: string };
  /**
   * Agent of the run tree's root operation: the agent the user started. A
   * child copies its parent's value, so a sub-agent or group member resolves
   * to the agent that was asked, not to itself. Spend attribution reads it
   * through {@link resolveRunRootAgentId}.
   */
  rootAgentId?: string;
}

/**
 * Agent at the root of the run tree. A root run is its own root; a child
 * without a recorded root (its parent's state was gone when it started) has
 * none, so callers fall back to ordinary attribution instead of guessing.
 */
export const resolveRunRootAgentId = (origin?: AgentRunOrigin): string | undefined =>
  origin?.lineage?.rootAgentId ??
  (origin?.lineage?.parentOperationId ? undefined : origin?.agentId);

/**
 * Server-authored provenance for a continuation created from a durable human
 * intervention claim. Lets a retry tell this exact continuation apart from an
 * unrelated operation that happens to reuse an id.
 */
export interface InterventionContinuation {
  resolutionRequestId: string;
  sourceOperationId: string;
  sourceToolMessageIds: string[];
}

/**
 * Where this run came from: who asked for it, on which conversation node,
 * and where it sits in the run tree.
 *
 * Written by the caller and the orchestrator when the run is requested and
 * frozen from then on. Mirrors the durable operation row (which stays the
 * authority) so the runtime can hang its output on the right conversation
 * node without a lookup.
 */
export interface AgentRunOrigin {
  // --- Conversation node ---
  /** Effective message owner for this run (the group member when applicable). */
  agentId?: string;
  /** Assistant row the run streams into: its spinner anchor and error sink. */
  assistantMessageId?: string;
  /** Set when this run continues a durable human-intervention claim. */
  continuation?: InterventionContinuation;
  // --- Trigger ---
  /** Default assignee for tasks the run creates. */
  defaultTaskAssigneeAgentId?: string;
  documentId?: string;
  /** Agent a builder run configures; the run itself is owned by the builtin builder. */
  editingAgentId?: string;
  /** Group a group-builder run configures. */
  editingGroupId?: string;
  /** Why the run has its engine. Only logged. */
  engineNote?: RunEngineNote;
  groupId?: string;
  // --- Run tree ---
  lineage?: AgentRunLineage;
  /** Project the conversation (or the run's task) belongs to. */
  projectId?: string;
  scope?: string;
  sessionId?: string;
  /** Run-scoped Agent Signal marker for background self-iteration / memory runs. */
  signal?: AgentSignalOperationMarker;
  /** Source user message that started the turn. */
  sourceMessageId?: string;

  taskId?: string;
  threadId?: string;
  topicId?: string;
  /** Request trigger (chat, eval, bot, …). */
  trigger?: string;
  userId?: string;

  workspaceId?: string;
}

/**
 * Under whose authority the run acts and what it is allowed to do.
 *
 * Decided by the host when the operation is created and frozen from then on;
 * each dispatch boundary only re-presents these facts (share-visitor grants,
 * device access) instead of re-deriving them.
 */
export interface AgentRunPrincipal {
  /** Who the run acts as. */
  actor?: {
    /** Sender / owner identity for bot-originated runs. */
    bot?: ChatTopicBotContext;
    /**
     * Principal pool the routed device lives in: `personal` when a workspace
     * run was routed to the caller's own device via a per-user `local` override.
     */
    deviceScope?: 'personal' | 'workspace';
    /** Server-only restrictions for a visitor turn without an Agent Share grant. */
    isolatedVisitorUserId?: string;
    /** Shared-agent visitor marker. Present only for a share-visitor run. */
    shareVisitor?: AgentShareVisitorContext;
  };
  /** Request provenance kept for auditing and spend attribution. */
  audit?: {
    clientIp?: string;
    userAgent?: string;
  };
  /** Decisions about what the run may do, made once per turn. */
  policy?: {
    /** Device-access decision; `reason` names the branch that granted or denied it. */
    deviceAccess?: { canUseDevice: boolean; reason: string };
    /** Tool-call patterns that always need a human. Unset falls back to the runtime default. */
    securityBlacklist?: SecurityBlacklistConfig;
    /** Approval mode for this run — `headless` for background and sub-agent runs. */
    userIntervention?: UserInterventionConfig;
  };
}

/**
 * How the run executes: the resolved execution plan plus the controls the
 * caller fixed for it. Frozen at creation. The model itself lives on
 * `AgentState.modelRuntimeConfig`; the tool set on `operationToolSet`.
 */
export interface AgentRunPlan {
  /** Evaluation execution controls (tool forwarding) for eval runs. */
  eval?: {
    connectorSnapshots?: EvalConnectorSnapshots;
    /** The only tool identifiers the attempt may see or call; see EvalRuntimeContext. */
    allowedTools?: string[];
    /** The eval attempt (case run or pass@k thread) this operation serves; inherited by sub-agents. */
    attemptId?: string;
    caseId?: string;
    /** Isolated Memory scope of the eval trial (server-created). */
    memory?: { fixtureHash: string; runId: string; threadId?: string; topicId: string };
    toolForwarding?: EvalToolForwardingConfig;
  };
  /** Where (and whether) the run executes, resolved once at the entry point. */
  execution?: ExecutionPlan;
  /** Operation-level skill set for the skill resolver. */
  skills?: OperationSkillSet;
  /** Whether LLM calls stream. Defaults to true. */
  stream?: boolean;
  /** Working directory the run executes in. */
  workingDirectory?: string;
}

/**
 * What the host needs to deliver and retry the run. Written by the host,
 * carried by the runtime without interpretation.
 */
export interface AgentRunHostEnvelope {
  acceptsArtboardWorks?: boolean;
  /**
   * The client that started this run renders `file` Works, so the pushed
   * `uiMessages` snapshots and `message_patch` revisions may carry them.
   * Declared by the client, like `clientProtocol`; absent keeps them out, which
   * is what a released desktop build without the `file` descriptor needs.
   */
  acceptsFileWorks?: boolean;
  /**
   * The client that started this run renders structured recovery cards inside
   * failed image-generation tool results (`image_tool_error_card`), so server
   * image tools may stop execution on terminal account/workspace errors without
   * stranding older clients that rely on a follow-up step for recovery UI.
   */
  acceptsImageToolErrorCard?: boolean;
  /**
   * Wire protocol the client that started this run asked for. `2` means that
   * client reconciles its message list from `message_patch` revisions, so the
   * host may stop pushing whole `uiMessages` snapshots with the step and
   * terminal events.
   *
   * Absent means `1`: an older bundle that only learns the settled list from
   * what the server pushes, or a client the rollout has not reached.
   * Deliberately declared by the client rather than derived from a preference
   * or a transport check — a desktop build months behind the server reads the
   * same events over the same socket, and guessing on its behalf is how it ends
   * up rendering a run it cannot reconstruct.
   */
  clientProtocol?: 1 | 2;
  /** Serialized lifecycle hook configs (webhook mode), so a queue worker can rebuild the dispatcher. */
  hooks?: SerializedAgentHook[];
  /** Opt into runtime state snapshots on step_complete events. Defaults to false. */
  includeFinalState?: boolean;
  /**
   * The client that started this run can execute single LLM attempts the
   * server relays to it (`llm_execute`), for model providers only the user's
   * device can reach (a local Ollama, a private-network endpoint). Declared by
   * the client, like `clientProtocol`; absent means no client will pick up a
   * relayed call, so such a provider fails fast instead of waiting.
   */
  llmExecutor?: AgentRunLlmExecutor;
  /** Queue retry policy for step scheduling. */
  queue?: { retries?: number; retryDelay?: string };
}

/**
 * A run parked because the LLM call of its next step can only run on the
 * user's device, and no client was there to take it (U4c). The step is
 * replayed from `resume` once a client that can execute `provider` asks to
 * continue; past `expiresAt` the run ends with an actionable error instead.
 */
export interface AgentRunClientLlmWait {
  /** The step's assistant row; the resumed call fills it instead of a new one. */
  assistantMessageId?: string;
  /**
   * The context the parked step ran with (minus per-step data), replayed on
   * resume so the call is rebuilt exactly — some phases add prompt content the
   * state does not hold. Absent on parks recorded before it existed.
   */
  context?: Pick<AgentRuntimeContext, 'initialContext' | 'metadata' | 'payload' | 'phase'>;
  expiresAt: string;
  /** Parent of the parked call's assistant row, for the replayed step. */
  parentMessageId?: string;
  /** Identifies this park, so a stale expiry check of an earlier one is a no-op. */
  parkedAt: string;
  provider: string;
  /** Why nobody executed the call (`no_executor`, `claim_timeout`, `not_delivered`). */
  reason: string;
}

/** A client's declaration that it can run relayed LLM attempts. */
export interface AgentRunLlmExecutor {
  /** Relay protocol versions the client speaks, e.g. `llm_relay@1`. */
  capabilities: string[];
  /**
   * Operation whose gateway channel the client listens on, when it is not the
   * run's own: a sub-agent inherits its parent's executor, but the tab only
   * subscribed to the parent's run, so the sub-agent's `llm_execute` rides that
   * channel. Set by the server, never by the client.
   */
  channelOperationId?: string;
  /** Stable id of the declaring client (tab / desktop window), preferred as the executor. */
  clientId: string;
  /** Provider ids this client confirmed it can reach directly. */
  providers: string[];
}

/**
 * Search route resolved once before the run starts. Declared here rather than
 * imported so the runtime package does not depend on the model catalog;
 * structurally identical to the resolver output in `model-bank`.
 */
export interface SearchDecisionSnapshot {
  enabledSearch: boolean;
  isModelHasBuiltinSearch: boolean;
  isProviderHasBuiltinSearch: boolean;
  useApplicationBuiltinSearchTool: boolean;
  useModelSearch: boolean;
}

/**
 * The agent definition as the host resolved it for this run.
 *
 * `Partial` because hosts snapshot only what the run needs; the identity
 * fields and the sub-agent override are run-level facts the host stamps on
 * top of the stored agent config.
 */
export interface RunAgentSnapshot extends Partial<LobeAgentConfig> {
  /** Agent-row description; surfaces in tracing spans and skill placeholders. */
  description?: string | null;
  id?: string;
  /**
   * This run's own choice on replaying historical reasoning, over the user's
   * setting for the model; `null` means none is sent. Set by evals only.
   */
  preserveThinkingOverride?: boolean | null;
  slug?: string | null;
  /**
   * Raw callSubAgent chatConfig override, stamped alongside the merged
   * chatConfig so explicit sub-agent reasoning choices can be re-applied over
   * the user's model-instance defaults.
   */
  subAgentChatConfigOverride?: Partial<LobeAgentChatConfig>;
}

/**
 * What the model is told about the run's world.
 *
 * Frozen when the operation is created: every field is a fact the host
 * resolved once (agent definition, group roster, project instructions, user
 * memory, channel facts) and the context engine only reads it back on each
 * step to assemble the system message. Nothing in here changes while the run
 * executes — a run that needs a different world is a different operation.
 */
export interface AgentWorldSnapshot {
  /** Agent definition snapshot: systemRole, chatConfig, agencyConfig … */
  agent?: RunAgentSnapshot;
  /**
   * Library skills the agent set to `auto` (explicit tri-state entries). A
   * library skill is opt-in per agent and `agent.plugins` is already collapsed
   * to pinned ids, so the skill pool reads the opted-in ones from here.
   */
  autoSkillIds?: string[];
  /** Channel-specific facts the model should know (bot platform, Discord …). */
  channel?: {
    botPlatform?: BotPlatformContext;
    discord?: DiscordContext;
  };
  /** Borrowed-connector attribution rendered into the system message. */
  connectorOwnershipNote?: string;
  /**
   * Plugin identifiers the agent explicitly disabled (tri-state entries).
   * `agent.plugins` is already collapsed to pinned ids, so the disabled set
   * is kept apart for the rules that must hide those tools from the model.
   */
  disabledPluginIds?: string[];
  /** Whether the context engine may inject {@link AgentWorldSnapshot.expertise}. */
  enableExpertise?: boolean;
  /** Evaluation prompt data for eval runs. */
  eval?: EvalContext;
  /** Expertise snapshot resolved once when this operation started. */
  expertise?: ExpertiseContextSnapshot;
  /** Multi-agent group roster (or bot-conversation fallback). */
  group?: AgentGroupConfig;
  /** Root instruction files of the bound project. */
  projectInstructions?: ProjectInstructionFile[];
  /** `none`: the context engine adds none of its own runtime prompt to this run. */
  runtimePrompt?: 'none';
  /** Search route resolved before the run started. */
  searchDecision?: SearchDecisionSnapshot;
  /**
   * Unnormalized stored `chatConfig` of a shared Agent, kept separate from
   * `agent.chatConfig` (which is normalized to Agent mode for execution) so
   * deferred share auto-grant resolution respects legacy explicit Chat-mode
   * share boundaries.
   */
  shareGrantChatConfig?: LobeAgentChatConfig;
  /** User memory the model may recall from. */
  userMemory?: UserMemoryConfig;
  /** IANA timezone used to render "now" for the model. */
  userTimezone?: string;
}

/**
 * Execution facts that are bound late.
 *
 * Unlike {@link AgentWorldSnapshot} and the execution plan, this is the one
 * business slot the runtime host may rewrite at a step boundary: a device
 * that was unrouted at creation can be bound once a tool result names it
 * (`computeDeviceContext`), and the bound device's system info feeds both
 * prompt placeholders and tool cwd resolution.
 */
export interface AgentRunBinding {
  /**
   * The agent-document index snapshot (rows + change notes) this run renders
   * from, pinned on its first step so later steps send the same index and
   * notes (see `resolveAgentDocumentIndex`). Replaced only when the history is
   * compressed mid-run.
   */
  agentDocumentIndex?: AgentDocumentIndexSnapshot;
  /**
   * Device routed for this run. `id` stays absent until a device is bound;
   * `systemInfo` may already carry a working directory for runs whose cwd was
   * resolved from a persisted device row.
   */
  device?: {
    id?: string;
    platform?: string;
    systemInfo?: Record<string, string>;
  };
  executionBinding?: ContextReplayExecutionBinding;
  /**
   * The cloud-sandbox facts the system prompt renders from (see
   * `SandboxContextSnapshot`), pinned on the run's first step so later steps
   * send the same `{{sandbox_workspace}}` / `{{sandbox_uploaded_files}}` text.
   * Replaced only when the history is compressed mid-run.
   */
  sandboxContext?: SandboxContextSnapshot;
  /**
   * The skill-index snapshot (rows + change notes) this run renders from,
   * pinned on its first step so later steps send the same `<available_skills>`
   * block and `<skills_changes>` notes (see `resolveSkillIndex`). Replaced only
   * when the history is compressed mid-run.
   */
  skillIndex?: SkillIndexSnapshot;
}

/** Where a cloud sandbox works; `null` in a {@link SandboxContextFact} means ephemeral. */
export interface SandboxPlacementFact {
  cwd?: string;
  mode: 'drive' | 'ephemeral' | 'persistent';
  /** The repositories the topic's environment checks out, in order. */
  repositories?: { folder?: string; ref?: string; repository: string }[];
  workingDir?: string;
}

/** A file synced into the sandbox upload directory. */
export interface SandboxUploadedFileFact {
  name: string;
  size?: number;
}

/**
 * One sandbox fact as the snapshot saw it, plus the changes since, each noted
 * on the user message of the turn that first saw it and replayed verbatim.
 */
export interface SandboxContextFact<T> {
  notes: { messageId: string; value: T | null }[];
  value: T | null;
}

/**
 * Keeps the cloud-sandbox blocks of the system prompt byte-stable.
 *
 * Where the sandbox works and which uploaded files it holds both render into
 * the cloud-sandbox tool's system role — the very start of the prompt — so
 * resolving them live rewrote the cached prefix whenever the user switched or
 * cleared the topic's folder, or uploaded a file, even while a run streamed.
 * They render from this snapshot instead; a change since reaches the model as
 * a note on the next user message, or at the prompt tail while a run is on.
 */
export interface SandboxContextSnapshot {
  /** Id of the newest compressed-history message when the snapshot was taken. */
  compressionId?: string;
  /** Absent until a step of the conversation resolved it (the tool may be off). */
  placement?: SandboxContextFact<SandboxPlacementFact>;
  /** ISO timestamp of when the snapshot was taken. */
  takenAt: string;
  uploadedFiles?: SandboxContextFact<SandboxUploadedFileFact[]>;
}

/** A filesystem skill found on the device after the run started. */
export interface DiscoveredAgentSkill {
  description: string;
  /** Absolute path of its `SKILL.md`. */
  location: string;
  name: string;
}

/**
 * Agent files (`AGENTS.md` / `CLAUDE.md`, project skills) found while the run
 * was working, when a file tool touched a directory the start-of-run scan did
 * not cover. The instructions themselves travel in that tool's result; this
 * record keeps them from being injected twice and lets `activateSkill` load
 * the skills. Bound to one device: a different device starts a fresh record.
 */
export interface DiscoveredAgentFiles {
  deviceId: string;
  /** Directories already walked, so a later call there skips the device round-trip. */
  dirs: string[];
  /** Absolute paths of the instruction files already shown to the model. */
  instructionPaths: string[];
  skills: DiscoveredAgentSkill[];
}

/**
 * Which loop-protection rule tripped the hard circuit breaker.
 * Carried on `AgentState['toolCallRepeatGuard']` so traces and analytics can
 * distinguish exact repeats, bursts, budgets, stale results, error streaks, and
 * explicit no-op loops without parsing stop text.
 */
export type ToolCallRepeatStopTrigger =
  | 'budget_exceeded'
  | 'burst_limit'
  | 'compaction_thrash'
  | 'error_streak'
  | 'exact_repeat'
  | 'noop_loop'
  | 'stale_result';

/**
 * Compact advisory reminder carried across turns (including across context
 * compaction) and rendered as a `virtual_tail` context fragment on the next
 * `call_llm` step so prompt-cache prefixes stay intact.
 */
export interface ToolCallRepeatGuidance {
  /** Which loop detector emitted this reminder. */
  kind: 'compaction_memory' | 'compaction_thrash' | 'error_streak' | 'noop_loop' | 'stale_result';
  /** Short, actionable guidance shown to the model. */
  message: string;
  /** Primary offending tool name (`apiName` or comma-separated list). */
  toolName: string;
}

/**
 * Consecutive turns in which an API succeeded with an explicit no-op result
 * (e.g. `activateTools` reporting every requested tool is already active).
 */
export interface ToolCallNoopStreak {
  /** Turns in a row in which this API returned a no-op result. */
  count: number;
  /** Machine-readable no-op category (`already_active`, `not_available`, `no_changes`). */
  reason: string;
  /** Like {@link count}, reset only when another tool produces novel progress. */
  uninterrupted: number;
}

/**
 * Agent's serializable state.
 * This is the "passport" that can be persisted and transferred.
 */
export type AgentRunToolChoice =
  'auto' | 'none' | 'required' | { function: { name: string }; type: 'function' };

export interface AgentState {
  /** Cumulative record of skills activated at step level */
  activatedStepSkills?: ActivatedStepSkill[];
  /** Cumulative record of tools activated at step level */
  activatedStepTools?: ActivatedStepTool[];
  /**
   * Context the run's caller attached when starting it (Runs API), rendered
   * into every step's request and never written to the conversation. A
   * replacement sent while the run is live is held outside the state (the
   * step loop owns this object) and wins over this copy. Present (possibly
   * empty) only on runs whose caller may replace it; other runs never look.
   */
  additionalContexts?: RuntimeAdditionalContextFragment[];
  // --- Late-bound execution facts ---
  /**
   * Execution facts bound at a step boundary (device routing, agent-document
   * index facts). The only business slot the host may write after creation.
   */
  binding?: AgentRunBinding;
  /**
   * Current calculated cost for this session.
   * Updated after each billable operation.
   */
  /**
   * Set while the run is parked in `waiting_for_client`: the step's LLM call
   * needs the user's device and no client was there to run it.
   */
  clientLlmWait?: AgentRunClientLlmWait;
  cost: Cost;

  /**
   * Optional cost limits configuration.
   * If set, execution will stop when limits are exceeded.
   */
  costLimit?: CostLimit;
  // --- Metadata ---
  createdAt: string;
  /**
   * Approval request the same LLM turn emitted after a tool that parked the
   * operation (`waiting_for_async_tool`). The step loop stops at the park, so
   * the request is held here and issued by the step that resumes the
   * operation — before the LLM runs again — instead of being dropped.
   */
  deferredHumanApproval?: AgentInstructionRequestHumanApprove;
  /** Agent files found mid-run; see {@link DiscoveredAgentFiles}. */
  discoveredAgentFiles?: DiscoveredAgentFiles;
  /** @deprecated Use `world.enableExpertise`. */
  enableExpertise?: boolean;
  error?: any;
  /** @deprecated Use `world.expertise`. */
  expertise?: ExpertiseContextSnapshot;
  /**
   * When true, the agent is in force-finish mode (maxSteps exceeded or
   * {@link timeLimit} passed). Tools are allowed to complete, but the next LLM
   * call will have tools stripped and a summary prompt injected to produce a
   * final text response.
   */
  forceFinish?: boolean;
  /** Which limit set {@link forceFinish}. */
  forceFinishReason?: 'step_limit' | 'time_limit';
  // --- Host envelope ---
  /** What the host needs to deliver and retry the run. Opaque to the runtime. */
  host?: AgentRunHostEnvelope;
  // --- Interruption Handling ---
  /**
   * When status is 'interrupted', this stores the interruption context
   * for potential resumption or cleanup.
   */
  interruption?: {
    /** Reason for interruption */
    reason: string;
    /** Timestamp when interruption occurred */
    interruptedAt: string;
    /** The instruction that was being executed when interrupted */
    interruptedInstruction?: any;
    /** Whether the interruption can be resumed */
    canResume: boolean;
  };
  lastModified: string;
  /**
   * User-facing count of LLM calls made by this operation.
   *
   * Kept in sync with `usage.llm.apiCalls` at every step boundary. Unlike
   * {@link stepCount}, tool-only runtime iterations do not increase it.
   */
  llmCalls?: number;

  /**
   * Most LLM calls this operation may make, counted like {@link llmCalls}. The
   * last one gets no tools, so the model answers with it. Calls made besides the
   * answers (a retry, the summary of a long conversation) count too, and one made
   * right before the last answer goes over the limit.
   */
  maxLlmCalls?: number;

  /**
   * Optional maximum number of steps allowed.
   * If set, execution will stop with error when exceeded.
   */
  maxSteps?: number;

  // --- Core Context ---
  messages: any[];

  /**
   * `messages` lacks rows this step wrote to the DB. Set by an executor that
   * skipped its re-read because the host rebuilds `messages` at the next step
   * entry (`MessageTransport.rehydratesAtStepEntry`); the host clears it there,
   * or refreshes `messages` itself when the step does not continue.
   */
  messagesStale?: boolean;

  /**
   * Run ledger the runtime and host write while the operation executes
   * (step tracking, work anchors, intervention preparation …). Facts that are
   * fixed at creation live in the typed slots (`origin`, `principal`, `plan`,
   * `world`, `binding`, `host`); `normalizeAgentState` lifts legacy keys out
   * of here on load.
   */
  metadata?: Record<string, any>;

  /**
   * Model runtime configuration
   * Used as fallback when call_llm instruction doesn't specify model/provider
   */
  modelRuntimeConfig?: {
    /**
     * Immutable operation snapshot shared by tool discovery and context processing.
     * Optional for operations created before this snapshot was introduced.
     */
    mediaCapabilities?: {
      audio?: boolean;
      video?: boolean;
      vision?: boolean;
    };
    /**
     * Every model fact the host read once when the operation was created (cards,
     * the user's model row, the reasoning config that won the topic pin). Every
     * LLM attempt of the run resolves its parameters from this snapshot, so an
     * edit the user makes mid-run lands on the next turn instead of changing the
     * payload between two steps. Absent on operations created before it existed,
     * and for an attempt on another model — those resolve live.
     */
    modelFacts?: FrozenModelFacts;
    model: string;
    provider: string;
    /**
     * Compression model configuration
     * Used for context compression tasks
     */
    compressionModel?: {
      model: string;
      provider: string;
    };
  };

  /**
   * Credentials this run listed once when it was created. A step renders
   * `{{CREDS_LIST}}` from here instead of asking the Market API again; absent
   * when the run has changed its own credentials since, and the steps after
   * that read the list live.
   */
  operationCredentials?: FrozenCredentialFacts;
  operationId: string;
  /** Operation-level tool set snapshot (immutable after creation) */
  operationToolSet?: OperationToolSet;
  // --- Origin ---
  /**
   * Where this run came from and where it sits in the run tree. Frozen when
   * the operation is created.
   */
  origin?: AgentRunOrigin;

  pendingApprovalBatch?: {
    assistantMessageId: string;
    id: string;
    sealed: true;
    stepIndex: number;
    /**
     * Previous durable batch whose still-pending rows were rebound into this
     * parked operation. The server notification adapter turns this into an
     * atomic generic-store supersession; keeping only authoritative source
     * identities here avoids coupling the runtime package to ActivityKit or a
     * Cloud database model.
     */
    supersedes?: {
      batchId: string;
      operationId: string;
      toolCallIds: string[];
    };
  };
  // --- HIL ---
  /**
   * Assistant placeholder seeded for a resume that starts by executing a tool
   * (e.g. a human-approved / auto-approved tool such as the tools activator).
   * The first `call_llm` after that tool consumes this id so its output reuses
   * the placeholder instead of creating a new message and orphaning the seed.
   * Cleared once consumed.
   */
  pendingAssistantMessageId?: string;
  pendingHumanPrompt?: { metadata?: Record<string, unknown>; prompt: string };

  pendingHumanSelect?: {
    metadata?: Record<string, unknown>;
    multi?: boolean;
    options: Array<{ label: string; value: string }>;
    prompt?: string;
  };
  /** toolCallId -> durable pending tool-message id for the current sealed batch. */
  pendingToolMessageIds?: Record<string, string>;
  /**
   * When status is 'waiting_for_human', this stores pending requests
   * for human-in-the-loop operations.
   */
  pendingToolsCalling?: ChatToolPayload[];
  // --- Plan ---
  /** How the run executes. Frozen at creation. */
  plan?: AgentRunPlan;
  // --- Principal ---
  /** Under whose authority the run acts and what it may do. Frozen at creation. */
  principal?: AgentRunPrincipal;
  /**
   * The turn's raw ask, kept ONLY while the run still owes its init.
   *
   * A run can be created before tool discovery and the context assembly have
   * happened; the step-0 worker does them and clears this in the same write that
   * saves what they produced. Its presence is therefore the signal:
   * a state carrying a request has not been initialized yet.
   *
   * Everything else the init needs is already on the other slots (`world.agent`,
   * `world.channel`, `principal.policy`, `host.hooks`, `modelRuntimeConfig` …) —
   * this is the residue those slots have no claim on.
   */
  request?: AgentRunInitRequest;
  /** @deprecated Use `principal.policy.securityBlacklist`. */
  securityBlacklist?: SecurityBlacklistConfig;

  // --- State Machine ---
  status:
    | 'idle'
    | 'running'
    | 'waiting_for_human'
    | 'waiting_for_async_tool'
    | 'waiting_for_client'
    | 'done'
    | 'error'
    | 'interrupted';

  // --- Execution Tracking ---
  /**
   * Number of execution steps in this session.
   * Incremented on each runtime.step() call.
   *
   * This is the scheduling/idempotency counter (QStash `stepIndex`, stale
   * delivery guards, resume). It intentionally keeps its original meaning so
   * workers from the previous build can keep scheduling during a rolling
   * deploy.
   */
  stepCount: number;

  /**
   * Set when the run ended because consecutive LLM turns kept naming tools
   * that do not exist (finish reason `tool_name_unresolved`). The run lands in
   * `status: 'done'` with its earlier work kept, so without this marker the
   * stop is indistinguishable from a real answer once the step's `done` event
   * is gone, and `agent_operations` cannot count it.
   */
  stoppedByUnresolvedToolNames?: boolean;

  systemRole?: string;

  /**
   * Wall-clock budget fixed at creation. The first step that starts after
   * `deadline` sets {@link forceFinish}, so the run wraps up with a summary
   * the same way it does at {@link maxSteps}.
   */
  timeLimit?: {
    /** ISO timestamp. */
    deadline: string;
    timeoutMs: number;
  };
  /**
   * Consecutive LLM turns that emitted the same normalized tool calls.
   * Only signatures present in the latest tool-calling turn are retained.
   */
  toolCallRepeatGuard?: {
    /**
     * Calls each budgeted API (`maxCallsPerOperation` on its manifest entry)
     * was asked for so far in this operation, keyed by tool identity without
     * arguments. Unlike `counts` it is never reset by a turn that skips the
     * API: the budget is for the whole operation.
     */
    apiCalls?: Record<string, number>;
    /**
     * Completed `compress_context` compactions in this operation. Used to
     * distinguish legitimate single post-compaction rereads from cross-compaction
     * thrashing loops that re-fetch the same unchanged content every cycle.
     */
    compactions?: number;
    counts: Record<string, number>;
    /**
     * APIs whose latest call failed, keyed by tool identity without arguments:
     * how many turns in a row they failed with the same (normalized) error, and
     * (`anyCount`/`anyUninterrupted`) with any error even if wording varied.
     * Written by the tool executors; dropped as soon as the API succeeds.
     * `uninterrupted` starts over only when another tool produces novel progress.
     */
    errorStreaks?: Record<
      string,
      {
        anyCount?: number;
        anyUninterrupted?: number;
        count: number;
        error: string;
        uninterrupted: number;
      }
    >;
    /**
     * APIs whose latest call succeeded with an explicit no-op outcome (such as
     * `activateTools` reporting every tool is already active), keyed by tool
     * identity without arguments. Persists across argument tweaks and context
     * compaction; dropped as soon as the API performs real work.
     */
    noopStreaks?: Record<string, ToolCallNoopStreak>;
    /**
     * Consecutive LLM turns that asked for a budgeted API past its budget.
     * Each of those turns got a rejected tool result; the run stops once the
     * model has ignored that feedback too many turns in a row.
     */
    overBudgetRounds?: number;
    /**
     * Tool call ids dispatched by the latest turn. Their results are read back
     * from `messages` on the next turn to update {@link staleResults}.
     */
    pendingCallIds?: string[];
    /**
     * Advisory soft-guidance note scheduled for the next `call_llm` step via
     * `virtual_tail` additional context. Cleared once delivered.
     */
    pendingGuidance?: ToolCallRepeatGuidance;
    /**
     * Bounded LRU of recently seen successful result hashes per semantic call
     * signature. Lets tool executors distinguish genuinely novel interleaved
     * progress from stale unchanged reads/screenshots that must not reset an
     * active error or no-op streak.
     */
    recentSuccessHashes?: Record<string, string[]>;
    /**
     * Results that carried something new so far: a call's first result, or one
     * that differs from every earlier result of that call. A repeat is only stale
     * when this has not moved since the call last ran.
     */
    novelResults?: number;
    /**
     * Total soft loop-guidance interventions delivered to the model in this
     * operation (for tracing and detour analytics).
     */
    softGuidanceCount?: number;
    /**
     * Per hashed call signature (tool + normalized arguments): the hash of its
     * latest result, the {@link novelResults} value when it came back, and how
     * many times in a row it came back unchanged with nothing new in between.
     * Unlike `counts` it spans the whole operation, so a model alternating
     * between two reads (which resets `counts` every turn) is still caught.
     * `resultKey` identifies the result (its tool message id, else the call
     * id): a repeat only counts while that result is still in `messages`, not
     * after compression folded it. `seen` holds the hashes of its different
     * results once there is more than one.
     */
    staleResults?: Record<
      string,
      {
        hash: string;
        novel: number;
        rereads?: number;
        resultKey?: string;
        sameCount?: number;
        seen?: string[];
        stale: number;
      }
    >;
    /**
     * Set on the turn the guard cut short. The run still lands in `status:
     * 'done'` — the turn was finalized without tool calls, which is what
     * finishing looks like — so without this marker a loop-death is
     * indistinguishable from a real answer, and nothing downstream can count
     * how often the guard fires.
     */
    stoppedByRepeatLimit?: boolean;
    /** Concise human-readable reason recorded when {@link stoppedByRepeatLimit} fires. */
    stoppedReason?: string;
    /** Offending tool identity recorded when {@link stoppedByRepeatLimit} fires. */
    stoppedTool?: string;
    /** Structured guard rule recorded when {@link stoppedByRepeatLimit} fires. */
    stopTrigger?: ToolCallRepeatStopTrigger;
  };
  /** Sent as `tool_choice` on every model call of the run (Runs API). */
  toolChoice?: AgentRunToolChoice;

  /**
   * Legacy mirrors of {@link OperationToolSet}, kept only so operations that
   * started before `operationToolSet` existed still resolve their tools. Nothing
   * writes them: the maps are the heaviest thing on the state and it is
   * re-serialized at every step boundary. Read through `selectToolManifestMap`
   * and friends, which prefer the slot; `normalizeAgentState` lifts these into it
   * on load.
   *
   * @deprecated Use `operationToolSet`.
   */
  toolExecutorMap?: Record<string, ToolExecutor>;

  /** @deprecated Use `operationToolSet.manifestMap`. */
  toolManifestMap?: Record<string, any>;

  /** @deprecated Use `operationToolSet.tools`. */
  tools?: any[];

  /** @deprecated Use `operationToolSet.sourceMap`. */
  toolSourceMap?: Record<string, ToolSource>;

  /**
   * How many consecutive LLM turns this operation has answered unresolvable
   * tool calls with a rejected tool result. Any resolved tool call reaching a
   * tool executor resets it to 0, so it measures a model stuck on names that do not exist,
   * not the run's lifetime total of typos. Operation-scoped on purpose: the same rejection rows
   * are also readable from the message history, but that history is rehydrated
   * from the DB on every step and carries earlier operations' rejections, so
   * counting rows there would spend a new operation's budget before it starts.
   */
  unresolvedToolFeedbackRounds?: number;
  // --- Usage and Cost Tracking ---
  /**
   * Accumulated usage statistics for this session.
   * Tracks tokens, API calls, tool usage, etc.
   */
  usage: Usage;

  /** @deprecated Use `principal.policy.userIntervention`. */
  userInterventionConfig?: UserInterventionConfig;

  // --- World snapshot ---
  /**
   * What the model is told about the run's world. Frozen at creation and
   * read by the context engine on every step.
   */
  world?: AgentWorldSnapshot;
}

/**
 * OpenAI Tool Call
 */
export interface ToolsCalling {
  function: {
    arguments: string;
    name: string; // A JSON string of arguments
  };
  id: string;
  /**
   * Gemini 3.x thought signature, captured from `functionCall.thoughtSignature` in the
   * streaming response. Must be round-tripped back in subsequent requests or Gemini will
   * 400 with a misleading "ordering" error. Optional; only set for Gemini 3.x tool calls.
   */
  thoughtSignature?: string;
  type: 'function';
}

/**
 * A registry for tools, mapping tool names to their implementation.
 */
export type ToolRegistry = Record<string, (args: any) => Promise<any>>;
