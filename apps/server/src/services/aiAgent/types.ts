import type { AgentRunLlmExecutor, AgentRunToolChoice } from '@lobechat/agent-runtime';
import type { BotPlatformContext } from '@lobechat/context-engine';
import type {
  AgentSenderMetadata,
  BotSenderMetadata,
  ChatTopicBotContext,
  ChatTopicWebhookContext,
  ExecAgentParams,
  ExternalOriginMetadata,
  HeteroBuiltinTools,
  LobeAgentChatConfig,
  LobeAgentConfig,
  MessageMetadata,
  RunEngineNote,
  RuntimeAdditionalContextFragment,
  RuntimeMentionedAgent,
  UserInterventionConfig,
  WorkingDirConfig,
  WorkspaceInitResult,
} from '@lobechat/types';

import type { EvalContext } from '@/server/modules/Mecha/ContextEngineering/types';
import type { AgentConfigWithId } from '@/server/services/agent';
import type { ClientRunSnapshot } from '@/server/services/agentRuntime/foregroundOperation';
import type { AgentHook } from '@/server/services/agentRuntime/hooks/types';
import type { EvalRuntimeContext } from '@/server/services/agentRuntime/types';
import type {
  WebhookRouteGrant,
  webhookRouteGrantKey,
} from '@/server/services/inboundWebhook/routeGrant';

import type { ChildSource } from '../goAgentRuntime/childTypes';
import type { WebhookSource } from '../goAgentRuntime/webhook';
import type { DeviceAccessReason } from './deviceAccessPolicy';
import type { RunFacts } from './runFacts';
import type { AgentShareGate } from './shareGate/types';

/**
 * Resolved run state shared by the {@link AiAgentService.execAgent} pipeline
 * stages (`pipeline/*`). Built once inside `execAgent` after agent/topic/turn
 * setup, then handed to each extracted stage so the data every stage consumes
 * is explicit instead of riding on closure variables.
 *
 * `agentConfig` is intentionally the same MUTABLE object `execAgent` holds:
 * stages append to `systemRole` (connector ownership notes, project
 * instructions) and later steps — `createOperation` in particular — must see
 * those writes.
 */
export interface ExecRunContext {
  agentConfig: AgentConfigWithId;
  appContext?: InternalExecAgentParams['appContext'];
  /** Persisted assistant placeholder row id (spinner anchor / error sink). */
  assistantMessageId: string;
  /**
   * Channel facts of a bot-originated run. Ambient like the agent config: the
   * operation keeps them on `principal.actor.bot` / `world.channel`, so a stage
   * that re-runs later reads them back from there rather than from the turn's
   * request.
   */
  /** Library skills the agent set to `auto`; mirrored on `world.autoSkillIds`. */
  autoSkillIds: string[];
  botContext?: InternalExecAgentParams['botContext'];
  botPlatformContext?: InternalExecAgentParams['botPlatformContext'];
  canUseDevice: boolean;
  deviceAccessReason: DeviceAccessReason;
  /** Tri-state disabled plugin identifiers; mirrored on `world.disabledPluginIds`. */
  disabledPluginIds: string[];
  discordContext?: InternalExecAgentParams['discordContext'];
  isolatedVisitorUserId?: string;
  /** Effective model for this run (topic-pinned model already applied). */
  model: string;
  parentMessageId?: string;
  /** Persistence-attribution agent id (Agent Signal marker aware). */
  persistAgentId: string;
  prompt: string;
  provider: string;
  /** The actual executing agent row id resolved from id/slug. */
  resolvedAgentId: string;
  /** The Go engine runs this turn, so it also reaches devices connected to its own gateway. */
  runByGo?: boolean;
  /**
   * Turn-invariant facts (device system info, the user's row), read once and
   * shared by every stage of the send window.
   */
  runFacts: RunFacts;
  /**
   * Shared-agent visitor gate for this run, mirrored from
   * {@link InternalExecAgentParams.shareGate} so every extracted pipeline stage
   * can enforce it without threading a separate argument. Undefined for every
   * ordinary (non-share) run.
   */
  shareGate?: AgentShareGate;
  /** The group a reused Group Agent Builder topic was opened on — see `TurnSetupResult`. */
  topicEditingGroupId?: string;
  /** Topic id — guaranteed to exist by the time pipeline stages run. */
  topicId: string;
  trigger?: string;
  /** User turn row id; undefined when the run starts from history (resume). */
  userMessageId?: string;
  /**
   * Metadata the user turn row was persisted with (attached content, steer,
   * trigger, …); undefined when no row was created. Stages read attached content
   * from here rather than from request fields, so a field persisted on the row
   * is also the field the run sees.
   */
  userMessageMetadata?: MessageMetadata;
}

/**
 * Internal params for execAgent with step lifecycle callbacks
 * This extends the public ExecAgentParams with server-side only options
 */
export interface InternalExecAgentParams extends ExecAgentParams {
  acceptsArtboardWorks?: boolean;
  /**
   * The calling client renders `file` Works in pushed snapshots, derived from
   * the `streamFeatures` it declared on `aiAgent.execAgent`. See
   * `OperationCreationParams.acceptsFileWorks`.
   */
  acceptsFileWorks?: boolean;
  /**
   * The calling client renders structured recovery cards for failed
   * image-generation tool results (`image_tool_error_card`), derived from
   * `aiAgent.execAgent`'s `streamFeatures`.
   */
  acceptsImageToolErrorCard?: boolean;
  /**
   * The calling client handles `member_runtime_end`, derived from the
   * `streamFeatures` it declared on `aiAgent.execAgent`. See
   * `OperationCreationParams.acceptsMemberRuntimeEnd`.
   */
  acceptsMemberRuntimeEnd?: boolean;
  /**
   * Context the caller attaches to this run (`POST /api/v1/runs`): rendered
   * into every step's request and never written to the conversation. Replaced
   * mid-run through `redisService.agentRunContext`.
   */
  additionalContexts?: RuntimeAdditionalContextFragment[];
  /** Additional plugin IDs to inject (e.g., task tool during task execution) */
  additionalPluginIds?: string[];
  /** Trusted settings frozen by a durable dispatcher, never accepted from a client. */
  agentConfigSnapshot?: LobeAgentConfig;
  /**
   * The sending agent of an agent → agent turn, already resolved from its
   * `sourceOperationId` by the server. Set by a queued follow-up, whose sender
   * was resolved when it was queued: by the time it starts, the sending run may
   * have settled and could no longer vouch for it. Never client-passable.
   */
  agentSender?: AgentSenderMetadata;
  /** API key that authenticated the originating OpenAPI request; server-derived, never client input. */
  apiKeyId?: string;
  /**
   * Server-authored generic intervention claim id. When present, the message
   * claim stores this exact id so a retry after dispatch-but-before-publish can
   * prove the runtime side effect already happened. Never client-passable.
   */
  approvalResolutionRequestId?: string;
  /**
   * Server-authored parked operation expected on every claimed tool row. Used
   * to retire its Redis/agent_operations lifecycle only after the replacement
   * continuation has been scheduled. Never client-passable.
   */
  approvalSourceOperationId?: string;
  /** Internal origin of an authorized task from the batch route. Never set by a client. */
  batchStart?: true;
  /** Bot context for topic metadata (platform, applicationId, platformThreadId) */
  botContext?: ChatTopicBotContext;
  /** Bot platform context for injecting platform capabilities (e.g. markdown support) */
  botPlatformContext?: BotPlatformContext;
  /**
   * Real platform author of a bot-channel turn, persisted on the inbound user
   * message as `metadata.botSender` so the UI shows them instead of the owner.
   */
  botSender?: BotSenderMetadata;
  /**
   * External agent runtimes (Claude Code, Codex): whether the agent keeps its own
   * built-in tools next to `functionTools`. Unset: `none` when `functionTools`
   * are given, else `default`.
   */
  builtinTools?: HeteroBuiltinTools;
  /**
   * chatConfig overrides (thinking / reasoning-effort extend params) merged over
   * the executing agent's own chatConfig, skipping nulled keys. Internal-only:
   * set by the callSubAgent thread-run path, never client-passable.
   */
  chatConfigOverride?: Partial<LobeAgentChatConfig> | null;
  /**
   * The composer's view of this conversation's runs at send time. Diagnostic
   * only: persisted when this start supersedes a live run, never used to decide.
   */
  clientRunSnapshot?: ClientRunSnapshot;
  /**
   * Thread `execAgent` materialised from `appContext.newThread` for THIS turn.
   * Internal-only: set by the wrapper after it creates the row, never
   * client-passable. Tells the turn its thread is brand new, so the first
   * message anchors on the branch point instead of a (non-existent) spine head.
   */
  createdThreadId?: string;
  /** Cron job ID that triggered this execution (if trigger is 'cron') */
  cronJobId?: string;
  /** Disable only local-system while preserving other tools. Useful for signal-only evals. */
  disableLocalSystem?: boolean;
  /** Disable the self-iteration declaration tool for reviewer/runtime paths. */
  disableSelfFeedbackIntentTool?: boolean;
  /** Disable all tools (no plugins, no system manifests). Useful for eval/benchmark scenarios. */
  disableTools?: boolean;
  /** Discord context for injecting channel/guild info into agent system message */
  discordContext?: any;
  /**
   * The engine of this round was settled before it could start: whoever reserved its operation did,
   * or the send that then waited for a free slot. It does not draw again. `note` says how, if that
   * was a matter of the rollout.
   */
  engineDecision?: { note?: RunEngineNote };
  /**
   * Inject a user-role message into the LLM context for this turn WITHOUT
   * persisting it (no DB row, no Agent Signal). Used for ephemeral orchestration
   * instructions — e.g. a group supervisor's `<speaker>` instruction to a member —
   * so it drives the member's response without polluting the group conversation.
   * Requires `suppressUserMessage` (the turn runs off existing history).
   */
  ephemeralUserMessage?: string;
  /** Eval context for injecting environment prompts into system message */
  evalContext?: EvalContext;
  /** Eval execution controls, such as fixture tool forwarding. */
  evalRuntime?: EvalRuntimeContext;
  /**
   * Restrict this orchestration turn to exactly these plugins. Unlike
   * `additionalPluginIds`, this excludes the agent's pinned and default tools
   * as well as activator-discoverable manifests.
   */
  exclusivePluginIds?: string[];
  /**
   * Provider event that produced this server-injected turn (a GitHub CI
   * failure waking the agent, …), persisted on the user message as
   * `metadata.externalOrigin` so the bubble carries its source.
   */
  externalOrigin?: ExternalOriginMetadata;
  /** External files to upload to S3 and attach to the user message */
  files?: Array<{
    /** Pre-downloaded buffer (from adapter/platform layer) */
    buffer?: Buffer;
    mimeType?: string;
    name?: string;
    size?: number;
    /** External URL — fetched if no buffer provided */
    url?: string;
  }>;
  /**
   * This start stopped the run the topic had, which may still be saving its last text. Set by
   * `runWithTopicStart`.
   */
  followsStoppedRun?: boolean;
  /** Client-side function tools from Response API — injected into LLM with source='client' */
  functionTools?: Array<{ description?: string; name: string; parameters?: Record<string, any> }>;
  /** External lifecycle hooks (auto-adapt to local/production mode) */
  hooks?: AgentHook[];
  /** Initial LLM-call count offset for resumed operations (accumulated from previous runs) */
  initialLlmCalls?: number;
  /** Initial step count offset for resumed operations (accumulated from previous runs) */
  initialStepCount?: number;
  /**
   * This start came from a person waiting at a composer, not from a background
   * producer (task callback, cron, bot, API). Interactive starts serialize only
   * on the short topic-start reservation and never on `runningOperation` — the
   * client already owns "one foreground turn at a time" with a queue and a UI,
   * and a refusal here destroys the message before it is ever persisted.
   */
  interactiveStart?: boolean;
  /** Trusted server dispatch only: isolate an existing visitor topic from owner context. Grants no access. */
  isolatedVisitorUserId?: string;
  /** Only the server's Redis drain can mark an already accepted legacy entry.
   * An ordinary non-superseding CLI send also sets queuedSuccessor. */
  legacySteerDelivery?: true;
  /**
   * The client's relay executor. Server callers may also set the channel it
   * relays on (`channelOperationId`), which a client never can.
   */
  llmExecutor?: AgentRunLlmExecutor;
  /**
   * Explicit server-only opt-in for an unattended topic run to surface in Inbox.
   * Set running atomically with its operation marker before dispatch; existing
   * terminal settlement then projects done to unread and errors to active.
   * Never inferred from trigger or accepted from client/API parameters.
   */
  markTopicRunning?: boolean;
  /** Most LLM calls of the run, the closing answer included; see `AgentState.maxLlmCalls` */
  maxLlmCalls?: number;
  /** Maximum steps for the agent operation: an LLM call is one, the tools it calls are another */
  maxSteps?: number;
  /**
   * Agents the user @-mentioned in this message (multi-mention). When present
   * (and non-group), the run enables the callAgent tool and persists the mentioned
   * agents into the runtime `initialContext` so the context engine injects the
   * delegation context at step time — making the supervisor delegate to them
   * instead of answering itself. Mirrors the client runtime's mention wiring.
   */
  mentionedAgents?: RuntimeMentionedAgent[];
  /** OAuth client whose token authenticated the originating OpenAPI request; server-derived. */
  oauthClientId?: string;
  /** Prepare dependent records after the operation is persisted, before any execution dispatch. */
  onOperationCreated?: (operationId: string) => Promise<void>;
  /** Parent message ID to continue from. Only takes effect when resume is true */
  parentMessageId?: string;
  /** User turn already saved and verified by a trusted server dispatcher. */
  persistedUserMessageId?: string;
  /**
   * This run's own choice on replaying historical reasoning, over the user's
   * setting for the model; `null` means none is sent. Set by evals only.
   */
  preserveThinkingOverride?: boolean | null;
  /** Server-verified ids of entries being consumed by this successor. */
  queuedEntryIds?: string[];
  /**
   * A server-started turn that takes over where a finished run left off (the
   * server-side drain of queued follow-ups). Non-interactive thread starts
   * must hold the thread-start fence and find no other live run — see
   * `startOnThread`. Unlike `steer`, it never marks the user message.
   */
  queuedSuccessor?: boolean;
  queueRetries?: number;
  queueRetryDelay?: string;
  /**
   * The run must take place on the requested `deviceId`: refuse it, before
   * anything is written, when the agent's effective execution target would drop
   * that device (a workspace agent fixed to another target). Without it the
   * device is a preference the target policy may override.
   */
  requireDevice?: boolean;
  /** Stable assistant row for a worker dispatching a pre-persisted worktree turn. */
  reservedAssistantMessageId?: string;
  /** An idle operation reserved by the dispatcher for this exact Agent, topic and requester. */
  reservedOperationId?: string;
  /** Whether to continue execution from an existing persisted message */
  resume?: boolean;
  /**
   * When present, this execAgent call acts as the "continue" step for a
   * previous op that hit `human_approve_required`. The service writes the
   * decision to the target tool message and either runs the approved tool
   * (`approved`), halts with `reason='human_rejected'` (`rejected`), or
   * surfaces the rejection as user feedback so the LLM can respond
   * (`rejected_continue`). `parentMessageId` must point at the pending tool
   * message.
   */
  resumeApproval?: {
    decision: 'approved' | 'rejected' | 'rejected_continue';
    parentMessageId: string;
    rejectionReason?: string;
    toolCallId: string;
  };
  /**
   * Batch form of `resumeApproval` — every decision the user made in ONE
   * action ("approve all" on a parallel tool batch). The service applies each
   * decision to its tool message and resumes with a single `call_tools_batch`
   * covering all approved tools, so the LLM is continued exactly once with the
   * complete result set.
   *
   * Resolving a parallel batch as N sequential `resumeApproval` calls instead
   * produces N operations, and each one continues the LLM while the tools not
   * yet approved are still empty rows. Mutually exclusive with
   * `resumeApproval`; when both are absent nothing approval-related runs.
   */
  resumeApprovals?: {
    decision: 'approved' | 'rejected' | 'rejected_continue';
    parentMessageId: string;
    rejectionReason?: string;
    toolCallId: string;
  }[];
  /**
   * When present, this execAgent call resumes a previous op that paused on a
   * `humanIntervention: 'always'` tool (e.g. lobe-agent `askUserQuestion`). The
   * service writes the human-provided `content` as the target tool message's
   * result and resumes from `phase: 'tool_result'` — the tool is NOT
   * re-executed. `parentMessageId` must point at the pending `role='tool'`
   * message. Mutually exclusive with `resumeApproval`.
   */
  resumeToolResult?: {
    content: string;
    outcome?: 'skipped' | 'submitted';
    parentMessageId: string;
    pluginState?: Record<string, unknown>;
    rejectionReason?: string;
    toolCallId: string;
  };
  /**
   * Holder of the concurrency slot the dispatcher already took for this run, so
   * it could wait for a free one before starting. The run keeps that slot.
   */
  runSlotHolderId?: string;
  runtimePrompt?: 'none';
  /**
   * Skill identifiers the user selected for this message. Persisted on the
   * user message (`metadata.selectedSkillIds`) and, together with the ones
   * earlier turns of the topic selected, injected with their bodies like a
   * pinned skill. Never widens what the skill pool already allows.
   */
  selectedSkillIds?: string[];
  /**
   * Tool identifiers the user @-mentioned in this message. Merged into the
   * agent's plugin set for this run (alongside `additionalPluginIds`) so a
   * mentioned tool that isn't pinned to the agent — e.g. a custom MCP connector
   * picked from the @ list — is enabled and callable. User-scoped lookups
   * downstream (connectors, installed plugins) keep it to the caller's own tools.
   */
  selectedToolIds?: string[];
  /**
   * When the user sent this turn, when that was before the run started (a
   * queued follow-up). Server-set only; the run's start time otherwise.
   */
  sentAt?: Date;
  /**
   * Shared-agent visitor gate. Set ONLY by the shareChat router after the
   * share access check — never client-passable. Restricts tools/memory/files at
   * operation-build time, denies device access, and scopes the visitor's rows.
   */
  shareGate?: AgentShareGate;
  /** Abort startup before the agent runtime operation is created */
  signal?: AbortSignal;
  /**
   * With `agentConfigSnapshot`, still layer the caller's own device override on top, as an
   * ordinary conversation would. Set by a Channel run whose member has no device picked in the
   * Channel; the snapshot keeps deciding everything else. Server-only, never client-passable.
   */
  snapshotFollowsCallerDevice?: boolean;
  /**
   * The send directly steered the turn it replaces: an interrupting "send
   * now", not a follow-up that waited in queue and started as the next turn.
   * The user message is persisted with `metadata.steer` so it renders as a
   * continuation of the steered turn.
   */
  steer?: boolean;
  /**
   * Whether the LLM call should use streaming.
   * Defaults to true. Set to false for non-streaming scenarios (e.g., bot integrations).
   */
  stream?: boolean;
  /**
   * Run the turn off existing topic history without injecting a new user message
   * (no user-message row, no Agent Signal source event). The agent responds to
   * whatever the context engine surfaces as the latest turn. Used by auto-repair,
   * where the failure feedback already lives on the verify card in history.
   * `prompt` is still used for the operation title / logs. Unlike `resume`, this
   * starts a fresh operation and skips the resume-specific validation.
   */
  suppressUserMessage?: boolean;
  /** Task ID that triggered this execution (if trigger is 'task') */
  taskId?: string;
  /** The caller holds the thread's start fence, see `startOnThread`. */
  threadStartFenceHeld?: boolean;
  /**
   * Wall-clock budget in ms. Past it the run wraps up with a summary, like at
   * `maxSteps` (`state.timeLimit`).
   */
  timeLimitMs?: number;
  /**
   * Custom title for the topic.
   * When provided (including empty string), overrides the default prompt-based title.
   * When undefined, falls back to prompt.slice(0, 50).
   */
  title?: string;
  toolChoice?: AgentRunToolChoice;
  /**
   * Force the effective `chatConfig.toolMode` for this run. Set by IM bot
   * conversations where the user explicitly switched mode via `/mode` —
   * an explicit per-conversation choice, so it wins over the agent's own
   * chatConfig AND workspace member-mode overrides.
   */
  toolModeOverride?: 'agent' | 'chat';
  /** Running operation that owns the topic for an internally spawned child run. */
  topicStartOwnerOperationId?: string;
  /**
   * Re-enter a topic-start reservation already acquired by an upstream caller,
   * such as TaskResultBridgeService.
   */
  topicStartReservationId?: string;
  /** Topic creation trigger source ('cron' | 'chat' | 'api' | 'task') */
  trigger?: string;
  /** Set by the authenticated host entry point only. Never read from an HTTP body. */
  turnSource?:
    | { kind: 'scheduled' | 'task' | 'bot' | 'callback' | 'verify'; sourceId: string }
    | ChildSource
    | WebhookSource;
  /**
   * User intervention configuration
   * Use { approvalMode: 'headless' } for async tasks that should never wait for human approval
   */
  userInterventionConfig?: UserInterventionConfig;
  [webhookRouteGrantKey]?: WebhookRouteGrant;
  /**
   * Server-only: the generic webhook thread a run starts for. Written to a
   * Topic the run creates as `metadata.webhook`, which is how later deliveries
   * of the same thread find that Topic. Ignored when the run continues one.
   */
  webhookThread?: ChatTopicWebhookContext;
}

/**
 * Result of {@link AiAgentService.resolveWorkspaceInit}: the cacheable scan
 * (`workspace`) plus the per-run resolved bound directory (`boundCwd`).
 *
 * `boundCwd` is deliberately kept OUT of {@link WorkspaceInitResult}: that type
 * is persisted into `devices.workingDirs[].workspace` and read by the web UI,
 * and its scanned root is always the enclosing `WorkingDirEntry.path` — not a
 * field on the scan. Surfacing it here lets the caller fill the system prompt's
 * project path placeholder (and the tool cwd/scope downstream) without re-loading
 * the device + topic the scan already read.
 */
export interface BindTopicWorkingDirectoryParams {
  config?: WorkingDirConfig;
  /** The topic's existing `metadata.boundDeviceId`, if any. */
  currentDeviceId?: string;
  currentWorkingDirectory?: string;
  /** The device {@link config} was resolved for. */
  deviceId?: string;
  topicId: string;
}

export interface ResolvedWorkspaceInit {
  boundCwd?: string;
  /**
   * The full config behind {@link boundCwd} (source path + repoType + the
   * active worktree). Callers persist THIS onto the topic, not the flat path:
   * project grouping keys off `config.path` (the source repo), so a run inside
   * a linked worktree must still file under its repo.
   */
  boundCwdConfig?: WorkingDirConfig;
  /** The device the topic's cwd is pinned on (`topic.metadata.boundDeviceId`). */
  topicDeviceId?: string;
  /**
   * The cwd the topic was ALREADY pinned to, so a caller can tell a first-time
   * binding from a no-op rewrite without re-reading the topic row.
   */
  topicWorkingDirectory?: string;
  workspace: WorkspaceInitResult;
}
