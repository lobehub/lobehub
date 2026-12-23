import type { AiModelReasoningConfig } from 'model-bank';
import { AiModelReasoningConfigWriteSchema } from 'model-bank/aiModel';
import { z } from 'zod';

import type { HeterogeneousRuntimeConfigField } from '../agent/heterogeneousRuntimeConfig';
import type {
  HeterogeneousReasoningEffort,
  HeterogeneousSpeedMode,
} from '../agent/heteroSelectorCapabilities';
import type { SerializedAgentHook } from '../agentHook';
import type { WorkingDirConfig } from '../device';
import { workingDirConfigSchema } from '../device';
import type { HeteroPermissionMode, HeteroPermissionModeFallback } from '../heteroPermissionMode';
import { HETERO_PERMISSION_MODES } from '../heteroPermissionMode';
import type { CodexPlanDecision } from '../heteroPlanMode';
import type { BotSenderMetadata } from '../message';
import type { BaseDataModel } from '../meta';
import type { OwnedWorktree } from '../ownedWorktree';
import type { OnboardingUnderstandingSession } from '../understanding';
import type { OnboardingTaskRecommendationSession } from '../user/onboardingTasks';
import type { TopicPullRequestsMeta } from '../work';
import type { TopicCredentialAllowances, TopicCredentialRequest } from './credentialRequest';

export type ShareVisibility = 'private' | 'link';

/**
 * Who in a team workspace may view a topic, stored on `topics.visibility`.
 *
 * - `null` is a business value, not a missing one: the topic follows its
 *   agent / group's view access. Every existing row carries it and the column
 *   has no default, so a topic only leaves that behavior when something sets it.
 * - `'private'`: only the topic's creator may view it.
 * - `'public'`: every member of the topic's workspace may view it.
 *
 * Only meaningful for workspace topics; personal topics ignore it.
 */
export const TOPIC_VISIBILITIES = ['private', 'public'] as const;
export type TopicVisibility = (typeof TOPIC_VISIBILITIES)[number];

/**
 * `ChatTopicMetadata.heteroRunAccount.accountId` of an explicit choice of the device's own CLI
 * login: the run takes no deployment-supplied account, whatever the deployment would give a run
 * with no choice. It names no account, so it is never recorded as one.
 */
export const DEVICE_LOGIN_RUN_ACCOUNT_ID = 'device-login';
export type TimeGroupId =
  'today' | 'yesterday' | 'week' | 'month' | `${number}-${string}` | `${number}`;

export type TopicGroupMode = 'byTime' | 'byProject' | 'flat' | 'byStatus' | 'byAgent' | 'byDevice';
export type TopicSortBy = 'createdAt' | 'updatedAt';

/**
 * Server-side ordering for the topic list query.
 * - `updatedAt` (default): favorites first, then most-recently-updated.
 * - `status`: favorites first, then by status priority
 *   (waitingForHuman → running → active → failed → completed →
 *   archived), then most-recently-updated within each status. Backs the
 *   sidebar "group by status" mode so the highest-priority topics stay on the
 *   first page regardless of pagination.
 */
export type TopicQuerySortBy = 'updatedAt' | 'status';

export interface GroupedTopic {
  children: ChatTopic[];
  /**
   * Set on a folder group only when another folder group shows the same path
   * on a different machine, so the renderer can name the device that tells
   * them apart.
   */
  deviceId?: string;
  id: string;
  title?: string;
}

export interface TopicUserMemoryExtractRunState {
  error?: string;
  /** Automatic extraction attempts in a row that failed since the last success. */
  failedAttempts?: number;
  lastMessageAt?: string;
  lastRunAt?: string;
  messageCount?: number;
  processedMemoryCount?: number;
  traceId?: string;
}

/**
 * The generic webhook thread a Topic was started for. Deliveries of the same
 * webhook and thread key continue this Topic; `threadKey` is empty for a
 * webhook that puts every call in one Topic.
 */
export interface ChatTopicWebhookContext {
  threadKey: string;
  webhookId: string;
}

export interface ChatTopicBotContext {
  applicationId: string;
  /**
   * Whether the sender, not being the owner, sits in a channel whose members
   * may all use the owner's devices (`settings.devicePolicy = 'channel'` +
   * `settings.deviceChannelAllowFrom`). Absent means no channel grant.
   */
  isDeviceChannelGranted?: boolean;
  /**
   * Whether the conversation is outside the channels the owner limited device
   * use to (`settings.deviceChannelPolicy = 'allowlist'` +
   * `settings.deviceChannelAllowFrom`). Denies device access to everyone,
   * the owner included. Absent means no channel restriction.
   */
  isDeviceChannelRestricted?: boolean;
  /**
   * Whether the sender, not being the owner, is on the owner's device list
   * (`settings.devicePolicy = 'allowlist'` + `settings.deviceAllowFrom`).
   * Computed with `isOwner` in `buildBotContext`; absent means not trusted.
   */
  isDeviceTrusted?: boolean;
  /**
   * Whether the message sender is the bot owner. Computed at the bot
   * router/dispatcher entry point as
   *   `senderExternalUserId === settings.userId`.
   *
   * Downstream policy (`resolveDeviceAccessPolicy`) consumes this directly
   * and never recomputes — the routers own the owner-identity check.
   *
   * Fail-closed: if `settings.userId` is missing or the sender ID can't be
   * resolved, this MUST be `false`. Never default to `true` "when in doubt".
   */
  isOwner: boolean;
  /**
   * Set when the run originated from the shared Messenger bot (Telegram global
   * token, Slack per-workspace install, Discord global token). The value is
   * the messenger installation key (`<platform>:<tenantId>` or
   * `<platform>:singleton`) — `BotCallbackService` uses its presence as the
   * deterministic switch to resolve credentials via the messenger install
   * store instead of `agent_bot_providers`.
   */
  messengerInstallationKey?: string;
  platform: string;
  platformThreadId: string;
  /**
   * Platform-assigned ID of the actual sender of the inbound message
   * (e.g. Discord/Slack `user.id`, Telegram `from.id`). Distinct from
   * `applicationId` (the bot itself) — required so downstream code can tell
   * "owner @ bot" apart from "external user @ bot" without re-reading
   * platform-specific message shapes.
   */
  senderExternalUserId: string;
}

export interface OnboardingSessionSnapshot {
  finishedAt?: string;
  lastActiveAt: string;
  /**
   * Written by Cloud's diagnostic onboarding topics, read by nothing. Kept so
   * Cloud type-checks against both sides of this change; remove once Cloud stops writing it.
   */
  phase?: string;
  startedAt: string;
  taskRecommendations?: OnboardingTaskRecommendationSession;
  understanding?: OnboardingUnderstandingSession;
  version: number;
}

/**
 * Provenance of a topic opened from another one (its parent topic): the topic
 * and agent it was opened from.
 *
 * A link only — the topic keeps its own agent, working directory and
 * lifecycle. While `detachedAt` is unset it lists under its parent
 * (`topic.getTopics({ openedByTopicId })`, `lh topic list --parent-topic-id`);
 * a detached one keeps the link as its origin.
 */
export interface TopicOpenedBy {
  /** The opener topic's agent, so a reader never has to load the opener. */
  agentId?: string;
  /** ISO time the link was written. */
  at: string;
  /** ISO time the topic was unlinked from its parent; it no longer lists under it. */
  detachedAt?: string;
  topicId: string;
}

export type ConversationMode = 'agent' | 'chat';

/** Topic fields a machine move stashes, see `ChatTopicMetadata.heteroSessionCarryover`. */
export type HeteroSessionCarryoverFields = Pick<
  ChatTopicMetadata,
  | 'heteroSessionBindingKey'
  | 'heteroSessionBindingKeyByWorkingDirectory'
  | 'heteroSessionId'
  | 'heteroSessionIdByWorkingDirectory'
  | 'workingDirectory'
  | 'workingDirectoryConfig'
>;

export interface HeteroSessionCarryover extends HeteroSessionCarryoverFields {
  /** Gateway device id of the machine the session lives on. */
  fromDeviceId: string;
}

/**
 * State of the conversation's "Save this workflow as a skill" entry, written on
 * the topic the user acted from. Any matching topic carrying it hides the entry
 * for that workflow, so one workflow is offered once.
 */
export interface TopicSkillCaptureState {
  /** ISO time of the last state change. */
  at: string;
  /** Background run that extracts the workflow, while `status` is `running`. */
  operationId?: string;
  /** Managed skill the run created or refined, once `status` is `done`. */
  skillDocumentId?: string;
  /** Display title of that skill. */
  skillTitle?: string;
  /** The reply the run's thread hangs under, to open the thread from. */
  sourceMessageId?: string;
  status: 'dismissed' | 'done' | 'failed' | 'running';
  /** Thread in this topic the run works in, which the user opens to follow it. */
  threadId?: string;
  /** Tool keys (`identifier/apiName`) of the workflow the entry was offered for. */
  toolKeys: string[];
  /** Set when the nightly review started the run; absent when the user did. */
  trigger?: 'nightly-review';
}

export interface ChatTopicMetadata {
  /** Watermark written by the background topic-summary workflow. */
  autoSummary?: {
    /**
     * Set when the summary model rejected the request for a reason only the user
     * can fix (invalid key, no balance, missing model). The watermark still moves,
     * so the topic is retried only after a new message.
     */
    failedAt?: string;
    failureReason?: string;
    lastMessageId: string;
    lastMessageUpdatedAt: string;
    /** Absent until a summary has been written for this topic. */
    summarizedAt?: string;
    version: number;
  };
  bot?: ChatTopicBotContext;
  botCreator?: BotSenderMetadata | null;
  boundDeviceId?: string;
  /** The Execute plan / Keep discussing buttons under the latest Codex plan. */
  codexPlanDecision?: CodexPlanDecision | null;

  /** Committed with the first user turn; later turns inherit this intent. */
  conversationMode?: ConversationMode;
  /**
   * Keys the topic's owner allowed an agent to use in this conversation, by agent id then key,
   * from a credential card. Written only by `vault.decideCredentialRequest`; the agent's next
   * external run here gets them in its environment.
   */
  credentialAllowances?: TopicCredentialAllowances;
  /** Credential cards external agent runs posted here (`lh vault request`). */
  credentialRequests?: TopicCredentialRequest[];
  cronJobId?: string;
  /**
   * The conversation's device was chosen explicitly for it (the composer's
   * picker preset, a project directory, or `lh topic send --new --device`), not
   * picked automatically by an `auto` agent. Later turns honour that choice
   * instead of picking a fresh online device, because the caller was told the
   * work stays on that machine.
   */
  deviceBindingPinned?: boolean;
  /**
   * Set on a topic created by editing and resending a user message of a
   * runtime whose native history cannot be rewound (Codex). The topic holds a
   * copy of the source ancestry but no native session, so a fresh local run
   * replays the copied history as `<previous_conversation>`. Ordinary topics
   * never carry it, so their fresh sessions keep starting without replay.
   */
  editedFrom?: { messageId: string; topicId: string };
  /**
   * The agent whose Profile page this Agent Builder conversation was started
   * from (mirrors `ExecAgentAppContext.editingAgentId`).
   *
   * Recorded for the same reason as {@link editingGroupId} — see there.
   */
  editingAgentId?: string;
  /**
   * The group whose Profile page this Group Agent Builder conversation was
   * started from (mirrors `ExecAgentAppContext.editingGroupId`).
   *
   * Builder panels run on one builtin agent shared by every target, and their
   * topics carry no `groupId` / `sessionId` on purpose — those columns would
   * pull the builder's side-conversation into the target's own chat read path.
   * So nothing else in the row records what the conversation was configuring.
   *
   * Showing the builder's full build history in one list is intentional, so
   * nothing filters on this today. It is captured because it can only be
   * captured now: the association exists solely at run time, and a topic
   * written without it can never be attributed afterwards.
   */
  editingGroupId?: string;
  /** Restored-history tail used as the source message for eval attempt threads. */
  evalHistoryTailMessageId?: string;
  /** Immutable initial Memory hashes keyed by run/topic/thread attempt ID, including empty fixtures. */
  evalMemoryFixtures?: Record<string, string>;
  /**
   * Scoped pointer to the currently active assistant message for a running
   * heterogeneous agent operation. Includes `operationId` so cold-start
   * replicas only use the value when it belongs to the current operation —
   * preventing a stale pointer from a previous run from corrupting a new one.
   * Updated on every step boundary.
   */
  heteroCurrentMsgId?: { msgId: string; operationId: string };
  /**
   * Topic-pinned reasoning effort for a heterogeneous agent (Claude Code /
   * Codex / …). Snapshotted from `agencyConfig.heterogeneousProvider.effort`
   * when the topic is created and overwritten when the user picks an effort
   * while the topic is active, so a single session can run at a higher effort
   * without retuning the agent. Resolved as "topic effort if present, else the
   * agent's effort" by `applyTopicModelToHeterogeneousProvider`.
   */
  heteroEffort?: HeterogeneousReasoningEffort;
  /**
   * Claude Code permission mode of this topic:
   * what its next run starts in, and the mode Claude Code last reported, so a
   * switch Claude Code made itself (leaving plan mode) sticks.
   */
  heteroPermissionMode?: HeteroPermissionMode;
  /** Why the last run was not in the picked mode; cleared by a run that was. */
  heteroPermissionModeFallback?: HeteroPermissionModeFallback | null;
  /**
   * Operation dispatched to `lh hetero exec` with a mode that asks, whose run
   * has not reported Claude Code's mode yet. Still set when it ends cleanly:
   * that `lh` predates permission modes (`outdatedCli`). Server-written only.
   */
  heteroPermissionModeReportPending?: string | null;
  /**
   * Codex Plan switch of this topic. Absent
   * until the user first turns it on: such a topic sends no collaboration
   * mode at all. Once set, every native turn sends `plan` (true) or
   * `default` (false) explicitly. Codex keeps the mode on the thread, so only
   * the user turns it off (the switch, or Execute plan).
   */
  heteroPlanMode?: boolean;
  /**
   * The deployment-supplied account this topic's heterogeneous runs use on one
   * device (gateway `deviceId`), instead of that device's own CLI login.
   * `DEVICE_LOGIN_RUN_ACCOUNT_ID` is an explicit choice of the device's own
   * login, which no deployment account may replace; `null` takes whatever the
   * deployment gives a run with no choice. Applies only while runs go
   * to that device; on any other device the agent's default for it applies.
   * Absent until the topic's first run there, which records the agent's default
   * for the device (see `resolveDeviceAgentRunAccountDefault`).
   */
  heteroRunAccount?: { accountId: string | null; deviceId: string };
  /** Latest Task run's dispatched settings; no args, credentials or system context. */
  heteroRuntimeConfig?: {
    /** Per-field configuration and provenance captured before dispatch. */
    fields: HeterogeneousRuntimeConfigField[];
    /** Durable operation whose metadata retains this same receipt. */
    operationId: string;
  };
  /**
   * Secret-free identity of the provider/auth binding that created
   * `heteroSessionId`. Resume is allowed only when this identity still matches.
   */
  heteroSessionBindingKey?: string;
  /** Binding identities paired with `heteroSessionIdByWorkingDirectory`. */
  heteroSessionBindingKeyByWorkingDirectory?: Record<string, string>;
  /**
   * The CLI session and working directory a topic left on the machine it was
   * moved away from. Kept until the first run on the new machine restores that
   * context there, which is lossy: Claude Code resumes a transcript rebuilt
   * from the conversation, other agents start fresh with its recent turns.
   * Moving back to `fromDeviceId` before that run puts the fields back as they
   * were, so nothing is rebuilt. Cleared once the new machine persists its own
   * session id.
   */
  heteroSessionCarryover?: HeteroSessionCarryover;
  /**
   * Persistent session id for a heterogeneous agent.
   * Saved after each turn so the next message in the same topic can resume
   * the conversation (e.g. Claude Code CLI uses `--resume <sessionId>`).
   *
   * Two write paths share this field:
   *
   *   - **Desktop renderer** writes from `executeHeterogeneousAgent` after
   *     the local CLI process finishes. Resume is gated on `workingDirectory`
   *     equality because CC stores sessions per-cwd under
   *     `~/.claude/projects/<encoded-cwd>/`.
   *   - **Cloud server** writes from `aiAgent.heteroFinish` (and from in-stream
   *     terminal events) when the sandbox CLI run completes. The sandbox
   *     mounts a stable cwd, so server-side resume does not check
   *     `workingDirectory`.
   */
  heteroSessionId?: string;
  /**
   * Heterogeneous-agent session ids scoped by effective working directory.
   * Claude Code stores native sessions under a cwd-specific project bucket, so
   * one topic may need different resume ids when the user switches worktrees.
   *
   * `heteroSessionId` remains the currently selected cwd's latest id for legacy
   * readers; this map lets the UI restore the right id when switching back.
   */
  heteroSessionIdByWorkingDirectory?: Record<string, string>;
  /**
   * For topics imported from local CLI transcripts: the source transcript's
   * last message timestamp at import time. The import picker compares it with
   * a fresh scan's endAt to detect "the transcript grew since last import"
   * (message counts are not comparable across transcript records and DB rows).
   */
  heteroSourceEndAt?: string;
  /**
   * Topic-pinned speed for a heterogeneous agent, snapshotted and overwritten
   * like `heteroEffort`. `default` is an explicit Standard pin that removes an
   * inherited Fast flag; legacy topics without it inherit the agent's speed.
   */
  heteroSpeed?: HeterogeneousSpeedMode;
  /** origin marker for imported topics, e.g. `claude-code-local` / `codex-local` */
  importedFrom?: string;
  /**
   * The newest agent message each viewer has seen in a messaging client (toby),
   * written by `POST /api/v1/im/topics/{topicId}/read`, keyed by viewer id.
   * Agent messages after the viewer's `readAt` count as unread. A viewer's entry
   * only ever moves forward, and tracking viewers separately keeps one member of
   * a shared workspace conversation from clearing everyone else's unread.
   * `createdAtUs` is the stored ordering value: it keeps the cursor comparable
   * after that message is deleted, and at the microseconds a Date drops.
   */
  imReadCursors?: Record<string, { createdAtUs: string; messageId: string; readAt: string }>;
  /**
   * Root operation that most recently consumed `runningOperation`.
   * Used to scope a post-terminal `unread` → `active` correction when the
   * watching client receives the terminal event after the server cleared the marker.
   */
  lastSettledOperationId?: string;
  /**
   * Measured dominant model by token volume, written by the usage roll-up
   * (`topicUsage.recompute`). This is an analytics projection of "what actually
   * ran", NOT the topic's configured model — the pinned/config model lives in
   * the top-level `topics.model` column (see `ChatTopic.model`).
   */
  model?: string;
  /**
   * Server-owned state of the personal onboarding topic: Understanding and task
   * recommendations attach here, and `finishedAt` closes them.
   */
  onboardingSession?: OnboardingSessionSnapshot;
  /**
   * The topic this one was opened from (its parent topic). Server-owned
   * (absent from the client-writable metadata schema), written once when the
   * topic is created with `execAgent({ openedByTopicId })` — e.g.
   * `lh topic send --new` run inside a conversation. See {@link TopicOpenedBy}.
   */
  openedBy?: TopicOpenedBy;
  /**
   * Worktrees the app created for this topic, and where their automatic
   * cleanup stands. Server-owned: claimed whenever metadata is written with
   * `workingDirectoryConfig.git.autoCreated`, and deliberately absent from
   * the client-writable metadata schema. See `./ownedWorktree`.
   */
  ownedWorktrees?: OwnedWorktree[];
  /**
   * A folder on the caller's own personal device this project conversation
   * moves to when its next turn starts — set by the Project tool's
   * `switchToPersonalDevice`. Unlike a project folder it is no project runner:
   * the move only pins this conversation to the device and folder. Server-only;
   * cleared once applied, and replaced by a later `switchRunner`. `userId` is
   * the device's owner: the move waits for a turn that member starts, since
   * the device is reachable only through their personal pool.
   */
  pendingPersonalDeviceMove?: { deviceId: string; path: string; userId: string };
  /**
   * A project folder this conversation moves to when its next turn starts —
   * set by the Project tool's `switchRunner`, which runs inside a turn and so
   * cannot move the conversation under it. Server-only; cleared once applied.
   */
  pendingProjectWorkingDirectoryId?: string;
  /**
   * A project conversation of a heterogeneous agent with a device of its own
   * (Claude Code, Codex) whose first run found that device offline, so it runs
   * in the cloud sandbox — and keeps running there, where its session lives.
   * Written by the server on that run (`withProjectSandboxFallback`).
   */
  projectSandboxFallback?: boolean;
  /** Measured dominant provider by token volume — see {@link ChatTopicMetadata.model}. */
  provider?: string;
  /**
   * PR links kept on the topic (found on its own
   * branch, or linked by hand) and the PRs removed from its lists. Server-owned —
   * written only by the `work.*TopicPullRequest` endpoints, never by a client
   * metadata patch.
   */
  pullRequests?: TopicPullRequestsMeta;
  /**
   * Topic-pinned reasoning effort / mode for the pinned API model
   * (`ChatTopic.model`). Mirrors the model pin: snapshotted from the user's
   * model-instance reasoning config when the topic is created, re-snapshotted
   * for the new model when the user switches model while the topic is active,
   * and overwritten when the user picks an effort while the topic is active.
   * Generation resolves "topic config if present (and its pinned model matches
   * the run model), else the user-level model-instance config" — see
   * `resolveEffectiveReasoningChatConfig`. An empty object is a valid snapshot:
   * it pins the topic to the model's own defaults.
   */
  reasoningConfig?: AiModelReasoningConfig;
  /**
   * Web (cloud) only. Ordered list of GitHub repos selected for this topic.
   * Each repo will be cloned into the Gateway sandbox before execution.
   * `workingDirectory` is kept in sync with repos[0] (the primary repo).
   */
  repos?: string[];
  /**
   * Currently running Gateway operation on this topic.
   * Set when agent execution starts, cleared when it completes/fails.
   * Used to reconnect WebSocket after page reload.
   */
  runningOperation?: {
    assistantMessageId: string;
    childOperations?: Array<{
      assistantMessageId: string;
      deviceId?: string;
      deviceUserId?: string;
      deviceWorkspaceId?: string;
      heteroType?: string | null;
      hooks?: SerializedAgentHook[];
      operationId: string;
      orchestrationRole?: 'supervisor' | 'member';
      scope?: string;
      threadId?: string | null;
    }>;
    /** Device selected for a notify-based platform task. */
    deviceId?: string;
    /** Personal-device owner used to route dispatch and cancellation through the same principal. */
    deviceUserId?: string;
    /** Workspace principal used for a workspace-enrolled device. */
    deviceWorkspaceId?: string;
    /** Notify-based platform type used to select the cancellation protocol. */
    heteroType?: string | null;
    /**
     * Serialized lifecycle hooks (onComplete / onError) registered for this run.
     *
     * Persisted so the heterogeneous-agent terminal path can fire them through
     * the same `hookDispatcher` the normal LLM runtime uses, instead of a
     * bespoke single-webhook callback. Read by every hetero terminal site —
     * the CLI exit (`aiAgent.heteroFinish`), the remote-agent `agentNotify`
     * done signal, and a synchronous dispatch failure — so the task lifecycle
     * (`onTopicComplete`) and IM bot completion callbacks fire uniformly.
     *
     * Only hooks carrying a webhook config are serializable (handler closures
     * can't cross a process boundary); queue mode delivers these webhooks while
     * local mode dispatches the in-memory handlers registered at dispatch time.
     */
    hooks?: SerializedAgentHook[];
    operationId: string;
    orchestrationRole?: 'supervisor' | 'member';
    scope?: string;
    /**
     * When this run claimed the topic, as an ISO string. This marker gates every
     * background existing-topic start (`TopicModel.tryReserveTaskCallback`), so
     * without a liveness stamp a run that dies before clearing it holds the
     * topic hostage forever.
     *
     * Optional for back-compat: markers written before this field existed carry
     * no stamp and cannot be proven live.
     */
    startedAt?: string;
    threadId?: string | null;
  } | null;
  /**
   * When the current run claimed this topic, as an ISO string. Stamped by the
   * server whenever a status write moves the topic into `running` (see
   * `TopicModel.update`), and read back only while the topic still is — a
   * leftover stamp under a finished topic means nothing.
   *
   * Exists for runs the server doesn't execute: a desktop heterogeneous CLI or
   * in-browser runtime writes no `agent_operations` row, so without this the
   * topic list has no start time to run an elapsed clock from. Server-executed
   * runs keep using their operation row, which is the more faithful record.
   */
  runStartedAt?: string;
  /**
   * Which of a workspace's drives this topic's cloud sandbox uses: `public`,
   * the drive every member shares, or `personal`, the member's own. Absent
   * means `public`, the only drive a workspace had before members had their
   * own. Ignored outside a workspace, where there is one drive. The server
   * issues the run's storage claim for this drive and nothing else, so a
   * folder path always means a folder on the drive named here. Mirrors
   * `SandboxDrive` in `@lobechat/builtin-tool-cloud-sandbox`, inlined to keep
   * this package free of a dependency on the tool layer.
   */
  sandboxDrive?: 'personal' | 'public';
  /**
   * The code environment this topic's sandbox is initialized from: its
   * repository is cloned and its setup command run once in the working
   * directory, whichever that is. In a temporary sandbox that is once per
   * sandbox; in a drive folder, once for the folder — a marker the script
   * leaves behind keeps it from running again. Nothing is tracked beyond that:
   * the folder is an ordinary folder afterwards.
   */
  sandboxEnvironmentId?: string;
  /**
   * Which CLOUD-SANDBOX INSTANCE this topic runs in — an **environment
   * directory**: a folder on the drive together with the packages its build
   * installed, restored into every session. Takes precedence over
   * {@link ChatTopicMetadata.sandboxWorkingDirectory}; a picker writes one and
   * clears the other.
   *
   * Two conversations that must not overwrite each other's files take two
   * instances of one environment rather than two directories under one, because
   * what was installed follows the directory — separating them at the directory
   * alone would leave both sharing, and overwriting, the same captured state.
   *
   * A preference, not a security boundary: the directory it resolves to is
   * composed onto the drive the signed entitlement names and fenced there, so
   * a value pointing outside is rejected by the execution plane rather than
   * trusted here. Ignored entirely when the run has no drive, which is why it
   * survives a downgrade — resubscribing puts the conversation back where it
   * was.
   *
   * Fixed for the life of a session — the execution plane binds the session on
   * its first call and refuses a snapshot under a different name — so a change
   * takes effect the next time the sandbox starts.
   *
   * The desktop counterpart is {@link ChatTopicMetadata.workingDirectory}; the
   * two never interact, one addresses the user's machine and the other a
   * directory inside a remote volume.
   */
  sandboxInstanceId?: string;
  /**
   * Creation-time only, never stored: the placement this topic is created with
   * is the plan's default, filled in by the composer rather than chosen. A
   * project conversation is given the project's repository checkout in its
   * place. The server reads it and drops it.
   */
  sandboxSeeded?: boolean;
  /**
   * Creation-time only, never stored: the composer explicitly chose a
   * temporary sandbox before the topic existed. Without it that choice looks
   * the same as no choice at all, and the server would apply a project's
   * repository checkout over it. The server reads it and drops it.
   */
  sandboxTemporary?: boolean;
  /**
   * The folder on the user's drive this topic's cloud sandbox works in,
   * relative to the drive's root; `'.'` is the root itself. Choosing a folder
   * IS the choice to persist: with neither this nor `sandboxInstanceId` the
   * run is a temporary sandbox. A preference like the instance — fenced by the
   * execution plane, and a folder deleted since it was picked sends the run to
   * a temporary sandbox (the composer says so) rather than recreating it.
   */
  sandboxWorkingDirectory?: string;
  /**
   * A deferred agent run on this topic. Present iff the topic status is
   * `scheduled`. Set to `null` to clear it (same clear-convention as
   * `runningOperation`); every reader treats a nullish value as "not scheduled".
   */
  scheduledRun?: TopicScheduledRun | null;
  /** The "Save this workflow as a skill" entry offered at the end of this topic. */
  skillCapture?: TopicSkillCaptureState;
  /**
   * Short-lived ownership marker used while a task result is being appended
   * and its continuation is being dispatched. Callback deliveries acquire
   * this only when `runningOperation` is empty, which serializes callback
   * bursts behind the foreground turn without holding a database transaction
   * open while the agent operation starts.
   */
  taskCallbackReservation?: {
    messageId: string;
    reservedAt: string;
  } | null;
  userMemoryExtractRunState?: TopicUserMemoryExtractRunState;
  userMemoryExtractStatus?: 'pending' | 'completed' | 'failed';
  /** The generic webhook thread this Topic was started for (see `ChatTopicWebhookContext`). */
  webhook?: ChatTopicWebhookContext;
  /**
   * Topic-level working directory.
   * On desktop: local filesystem path for the CC session cwd.
   * On web (cloud): URL of the primary GitHub repo (first item of `repos`).
   * Priority is higher than Agent-level settings. Also serves as the
   * binding cwd for a CC session — written on first CC execution and
   * checked on subsequent turns to decide whether `--resume` is safe.
   * For sidebar grouping, topics are bucketed by this field (byProject mode).
   */
  workingDirectory?: string;
  /**
   * Structured topic-level working directory snapshot.
   *
   * Kept as a single object, not a list. `workingDirectory` remains the
   * backwards-compatible effective path; this field preserves the source path
   * and git/worktree metadata needed to restore the same worktree when the user
   * switches back to the topic, and to render branch/worktree context in topic
   * lists without probing the device.
   */
  workingDirectoryConfig?: WorkingDirConfig;
}

/**
 * What a {@link TopicScheduledRun} does when it comes due.
 *
 * - `resume_after_rate_limit`: a heterogeneous turn that hit a provider rate
 *   limit; resumes the surviving CLI session from the failed assistant turn.
 * - `delayed_start`: a run the user deliberately deferred ("send this in 3
 *   hours"); replays a stored `execAgent` request as a fresh turn.
 */
export const TOPIC_SCHEDULED_RUN_KINDS = ['resume_after_rate_limit', 'delayed_start'] as const;

export type TopicScheduledRunKind = (typeof TOPIC_SCHEDULED_RUN_KINDS)[number];

/**
 * Lease taken by the cron dispatcher before it dispatches a scheduled run, so
 * two concurrent ticks / replicas never trigger the same run twice. Kind-agnostic.
 */
const topicScheduledRunClaimSchema = z.object({
  claimedAt: z.string(),
  expiresAt: z.string(),
  id: z.string(),
});

const topicScheduledRunBaseSchema = z.object({
  claim: topicScheduledRunClaimSchema.optional(),
  createdAt: z.string(),
  /**
   * The single due gate — the cron dispatches a scheduled topic once
   * `runAt <= now`, regardless of kind. Required: a scheduled run with no
   * `runAt` would otherwise be indistinguishable from "due immediately".
   *
   * Must be a UTC ISO-8601 timestamp (`…Z`, what `Date#toISOString` emits). The
   * dispatcher's due query compares it as text against `now().toISOString()`, so
   * a zoned offset (`…+08:00`) would silently break the ordering.
   */
  runAt: z.string().datetime(),
  updatedAt: z.string(),
});

const resumeAfterRateLimitRunSchema = topicScheduledRunBaseSchema.extend({
  /** The failed assistant turn that hit the rate limit (regenerated in place). */
  failedAssistantMessageId: z.string(),
  kind: z.literal('resume_after_rate_limit'),
  /** Diagnostics only — `runAt` is derived from `resetsAt` at write time. */
  rateLimit: z
    .object({ rateLimitType: z.string().optional(), resetsAt: z.number().optional() })
    .optional(),
  /** Resume snapshot; both fields are derivable from topic metadata but cached here. */
  resume: z
    .object({ sessionId: z.string().optional(), workingDirectory: z.string().optional() })
    .optional(),
  source: z.literal('heterogeneous_agent'),
  /** The user message whose turn is being continued. */
  userMessageId: z.string(),
});

const delayedStartRunSchema = topicScheduledRunBaseSchema.extend({
  kind: z.literal('delayed_start'),
  /** Model override captured at schedule time (the agent default is used if absent). */
  model: z.string().optional(),
  /** Provider override captured at schedule time. */
  provider: z.string().optional(),
  /**
   * The user turn to run when due. Persisted as a real message at schedule time,
   * so the pending prompt reads as the user's own words in the topic (and in any
   * list rendering the last message) instead of hiding in metadata.
   *
   * This message — not a copy in this payload — is the single source of truth for
   * the prompt: the dispatcher reads its content back, so editing a pending run
   * is just editing the message.
   */
  userMessageId: z.string(),
});

export const firstSendWorktreeSchema = z.object({
  baseBranch: z.string().min(1).max(1024).optional(),
  deviceId: z.string().min(1).max(256),
  path: z.string().min(1).max(4096),
  repoType: z.enum(['git', 'github']),
  sourcePath: z.string().min(1).max(4096),
});

const worktreeStartRunSchema = topicScheduledRunBaseSchema.extend({
  error: z.string().optional(),
  kind: z.literal('worktree_start'),
  operationId: z.string(),
  retryable: z.boolean().optional(),
  userMessageId: z.string(),
  waitingForDevice: z.boolean().optional(),
});

/**
 * A deferred agent run on a topic: *when* to run (`runAt`), a lease so only one
 * replica dispatches it (`claim`), and *what* to run (the `kind` variant).
 *
 * Stored on `topic.metadata.scheduledRun` and paired with topic
 * `status = 'scheduled'` — the two are written and cleared together, so a
 * scheduled topic always carries a dispatchable payload. The cron dispatcher
 * scans due topics and re-enters `AiAgentService.execAgent`; it does NOT enter
 * TaskLifecycle. Recurrence is deliberately out of scope: repeated execution
 * belongs to `tasks.automationMode = 'schedule'`.
 */
export const topicScheduledRunSchema = z.discriminatedUnion('kind', [
  resumeAfterRateLimitRunSchema,
  delayedStartRunSchema,
  worktreeStartRunSchema,
]);

export type TopicScheduledRunClaim = z.infer<typeof topicScheduledRunClaimSchema>;
export type ResumeAfterRateLimitRun = z.infer<typeof resumeAfterRateLimitRunSchema>;
export type DelayedStartRun = z.infer<typeof delayedStartRunSchema>;
export type FirstSendWorktree = z.infer<typeof firstSendWorktreeSchema>;
export type WorktreeStartRun = z.infer<typeof worktreeStartRunSchema>;
export type TopicScheduledRun = z.infer<typeof topicScheduledRunSchema>;

/**
 * The pre-`kind` payload, written by the first version of this mechanism (which
 * only ever parked rate-limited hetero continuations). It has neither `kind` nor
 * `runAt`: the due gate was `rateLimit.resetsAt` (epoch seconds), and an absent
 * one meant "due now".
 *
 * Rows in this shape are sitting in the DB when this code deploys, so the reader
 * upgrades them rather than a migration backfilling them — a scheduled run is
 * cleared the moment it dispatches, so the legacy shape drains on its own.
 */
const legacyRateLimitRunSchema = z.object({
  claim: topicScheduledRunClaimSchema.optional(),
  createdAt: z.string(),
  failedAssistantMessageId: z.string(),
  // Legacy by definition — a payload that carries a `kind` but failed the union
  // above is corrupt, and must be discarded rather than read as a rate limit.
  kind: z.undefined().optional(),
  rateLimit: z
    .object({ rateLimitType: z.string().optional(), resetsAt: z.number().optional() })
    .optional(),
  reason: z.literal('rate_limit'),
  resume: z
    .object({ sessionId: z.string().optional(), workingDirectory: z.string().optional() })
    .optional(),
  source: z.literal('heterogeneous_agent'),
  updatedAt: z.string(),
  userMessageId: z.string(),
});

/**
 * Read a stored `scheduledRun` in either the current or the legacy shape, or
 * `null` when it is neither (the caller discards those — see the dispatcher).
 *
 * Pairs with the due query in `TopicModel.getDueScheduledTopics`, which carries
 * the matching legacy fallback: the two must agree on what "due" means, or a row
 * this upgrades would never be selected in the first place.
 */
export const parseTopicScheduledRun = (raw: unknown): TopicScheduledRun | null => {
  const current = topicScheduledRunSchema.safeParse(raw);
  if (current.success) return current.data;

  const legacy = legacyRateLimitRunSchema.safeParse(raw);
  if (!legacy.success) return null;

  const { kind: _kind, reason: _reason, ...rest } = legacy.data;

  return {
    ...rest,
    kind: 'resume_after_rate_limit',
    // Reproduce the old gate exactly: the rate-limit reset if there was one, and
    // otherwise "due immediately" — which `createdAt`, always in the past, is.
    runAt: rest.rateLimit?.resetsAt
      ? new Date(rest.rateLimit.resetsAt * 1000).toISOString()
      : rest.createdAt,
  };
};

export const chatTopicMetadataUpdateSchema = z.object({
  boundDeviceId: z.string().optional(),
  heteroEffort: z
    .custom<HeterogeneousReasoningEffort>((value) => typeof value === 'string')
    .optional(),
  heteroSessionBindingKey: z.string().optional(),
  heteroSessionBindingKeyByWorkingDirectory: z.record(z.string(), z.string()).optional(),
  heteroSessionCarryover: z
    .object({
      fromDeviceId: z.string(),
      heteroSessionBindingKey: z.string().optional(),
      heteroSessionBindingKeyByWorkingDirectory: z.record(z.string(), z.string()).optional(),
      heteroSessionId: z.string().optional(),
      heteroSessionIdByWorkingDirectory: z.record(z.string(), z.string()).optional(),
      workingDirectory: z.string().optional(),
      workingDirectoryConfig: workingDirConfigSchema.optional(),
    })
    .optional(),
  heteroSessionId: z.string().optional(),
  heteroSessionIdByWorkingDirectory: z.record(z.string(), z.string()).optional(),
  heteroPermissionMode: z.enum(HETERO_PERMISSION_MODES).optional(),
  heteroPermissionModeFallback: z.enum(['outdatedCli', 'root']).nullable().optional(),
  heteroPlanMode: z.boolean().optional(),
  codexPlanDecision: z
    .object({ dismissed: z.boolean(), itemId: z.string().min(1) })
    .nullable()
    .optional(),
  heteroSpeed: z.enum(['default', 'normal', 'fast', 'ultrafast']).optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  lastSettledOperationId: z.string().optional(),
  reasoningConfig: AiModelReasoningConfigWriteSchema.optional(),
  repos: z.array(z.string()).optional(),
  // Runtime state and hooks are server-owned; clients may only clear a stale marker.
  runningOperation: z.null().optional(),
  taskCallbackReservation: z
    .object({
      messageId: z.string(),
      reservedAt: z.string(),
    })
    .nullable()
    .optional(),
  // The topic's own sandbox choices: which folder on the drive it works in, or
  // which instance (environment directory). Client-writable on purpose — the
  // execution plane fences both against the entitlement it was issued, so they
  // are preferences rather than boundaries.
  //
  // A key absent here is not rejected, it is silently dropped: this is a plain
  // `z.object()`, and stripping unknown keys is its default. So a field that
  // lives only on `ChatTopicMetadata` writes nothing and still answers 200 —
  // the interface and this schema are two declarations the type checker never
  // compares.
  sandboxDrive: z.enum(['personal', 'public']).optional(),
  sandboxEnvironmentId: z.string().max(255).optional(),
  sandboxInstanceId: z.string().optional(),
  sandboxWorkingDirectory: z.string().max(1024).optional(),
  scheduledRun: topicScheduledRunSchema.nullish(),
  workingDirectory: z.string().optional(),
  workingDirectoryConfig: workingDirConfigSchema.optional(),
});

/** Public topic metadata patch, distinct from the full persisted metadata. */
export type UpdateTopicMetadataInput = z.input<typeof chatTopicMetadataUpdateSchema>;

/**
 * Metadata a client may seed when creating a topic: the pinned reasoning
 * snapshot taken alongside the pinned model (see `snapshotAgentModel`).
 */
export const chatTopicCreateMetadataSchema = chatTopicMetadataUpdateSchema.pick({
  heteroEffort: true,
  heteroSpeed: true,
  reasoningConfig: true,
});

export interface ChatTopicSummary {
  content: string;
  model: string;
  provider: string;
}

/**
 * Canonical, ordered list of topic statuses. Single source of truth for both
 * the {@link ChatTopicStatus} type and the {@link chatTopicStatusSchema} zod
 * validator (consumed by the topic TRPC router). Add new statuses here.
 *
 * - `unread`: a completed generation the user hasn't read yet. Persisted so the
 *   unread indicator survives reload and syncs across devices; cleared back to
 *   `active` when the user opens the topic. See operation slice unread actions.
 */
export const TOPIC_STATUSES = [
  'active',
  'running',
  'waitingForHuman',
  'scheduled',
  'failed',
  'completed',
  'archived',
  'unread',
] as const;

/** Zod validator for {@link ChatTopicStatus}, derived from {@link TOPIC_STATUSES}. */
export const chatTopicStatusSchema = z.enum(TOPIC_STATUSES);

export type ChatTopicStatus = z.infer<typeof chatTopicStatusSchema>;

export interface ChatTopic extends Omit<BaseDataModel, 'meta'> {
  completedAt?: Date | null;
  /** USD cost of the topic, rolled up from its messages and runs; set by detail queries. */
  cost?: number | null;
  description?: string | null;
  favorite?: boolean;
  /** First user message (sliced server-side, used as preview fallback). */
  firstUserMessage?: string | null;
  /**
   * Whether a goal was planned in this conversation (`goals.subject_type =
   * 'topic'`). Only the per-agent sidebar list and the project topic list
   * select it; absent elsewhere.
   */
  hasGoal?: boolean;
  historySummary?: string;
  /** Total message count for the topic. */
  messageCount?: number | null;
  metadata?: ChatTopicMetadata;
  /**
   * The topic's pinned model — snapshotted from the agent default when the topic
   * is created, and overwritten when the user switches model while the topic is
   * active. Generation and ChatInput display resolve the effective model as
   * "topic model if present, else agent default" (see
   * `topicSelectors.getTopicModelById`). Distinct from the analytics
   * `metadata.model` (measured dominant model from the usage roll-up).
   */
  model?: string | null;
  projectId?: string | null;
  projectWorkingDirectoryId?: string | null;
  provider?: string | null;
  /**
   * Start time of the topic's current run — the latest top-level running
   * `agent_operations.startedAt`, set while `status === 'running'` — or, on a
   * topic still `active`, while its `metadata.runningOperation` names a live
   * top-level run the server started on its own (`lh topic send`, an API call)
   * — and null otherwise. Present on list queries that select the column (per-agent
   * / group sidebar lists, the queryTopics feed); absent on slim projections.
   * Lets lists show live elapsed time for runs that have no local operation
   * (e.g. after a page refresh, where only the active topic is reconnected).
   */
  runStartedAt?: Date | string | number | null;
  sessionId?: string;
  /**
   * Sort key for the sidebar list: the topic's latest message-activity time
   * (server `topicActivityAt`), falling back to `updatedAt`. Kept separate from
   * `updatedAt` so the client sort matches the server ORDER BY (no list jumping)
   * while `updatedAt` still reflects real row edits like rename/favorite.
   *
   */
  sortUpdatedAt?: number;
  status?: ChatTopicStatus | null;
  title: string;
  /** Tokens the topic used, rolled up with `cost`; set by detail queries. */
  tokenUsage?: number | null;
  trigger?: string | null;
  userId?: string;
}

export type ChatTopicMap = Record<string, ChatTopic>;

export interface TopicRankItem {
  agentId: string | null;
  count: number;
  id: string;
  title: string | null;
}

export interface RecentTopicAgent {
  avatar: string | null;
  backgroundColor: string | null;
  id: string;
  title: string | null;
}

export interface RecentTopicGroupMember {
  avatar: string | null;
  backgroundColor: string | null;
}

export interface RecentTopicGroup {
  id: string;
  members: RecentTopicGroupMember[];
  title: string | null;
}

export interface RecentTopic {
  agent: RecentTopicAgent | null;
  group: RecentTopicGroup | null;
  id: string;
  title: string | null;
  type: 'agent' | 'group';
  updatedAt: Date;
}

export interface CreateTopicParams {
  favorite?: boolean;
  groupId?: string | null;
  messages?: string[];
  metadata?: ChatTopicMetadata;
  /** Pinned model snapshot for the new topic (see `ChatTopic.model`). */
  model?: string;
  /**
   * Bind the new topic to a project without a directory (conversation-only).
   * Ignored when `projectWorkingDirectoryId` resolves — the directory carries
   * its own project.
   */
  projectId?: string;
  /**
   * Bind the new topic to a project working directory. The server resolves the
   * directory and pins its project, device and paths onto the topic — the same
   * binding `projectWorkingDirectory.startTopic` writes. Carried by the first
   * message of a conversation started from a project group's "+", so deferring
   * the topic creation does not drop the project membership.
   */
  projectWorkingDirectoryId?: string;
  provider?: string;
  sessionId?: string | null;
  title: string;
  trigger?: string;
}

export interface QueryTopicParams {
  agentId?: string | null;
  current?: number;
  /**
   * Scope an `agentId` query to the builder conversations that configured one
   * target — see `ChatTopicMetadata.editingGroupId`. Ignored without `agentId`.
   */
  editingAgentId?: string | null;
  editingGroupId?: string | null;
  /**
   * Exclude topics by status (e.g. ['completed'])
   */
  excludeStatuses?: string[];
  /**
   * Exclude topics by trigger types (e.g. ['cron'])
   * Ignored when includeTriggers is provided.
   */
  excludeTriggers?: string[];
  /**
   * Group ID to filter topics by
   */
  groupId?: string | null;
  /**
   * Include only topics whose trigger matches one of these values.
   * Takes precedence over excludeTriggers when provided.
   */
  includeTriggers?: string[];
  /**
   * Whether this is an inbox agent query.
   * When true, also includes legacy inbox topics (sessionId IS NULL AND groupId IS NULL AND agentId IS NULL)
   */
  isInbox?: boolean;
  /**
   * Only topics the caller created (`topics.userId`). Meaningful in a
   * workspace, where the list otherwise shows every member's topics.
   */
  onlyMine?: boolean;
  pageSize?: number;
  /**
   * Server-side ordering. Defaults to `updatedAt`. Use `status` to back the
   * sidebar "group by status" mode so high-priority topics stay on page one.
   */
  sortBy?: TopicQuerySortBy;
  /**
   * Include only topics matching the given trigger types (positive filter)
   */
  triggers?: string[];
  /**
   * When true, the response includes heavier card-detail fields
   * (`firstUserMessage`, `messageCount`, `description`, plus mock `cost` /
   * `tokenUsage`). Only the per-agent Topics management page opts in —
   * sidebar paths stay lean. `trigger` is returned either way.
   */
  withDetails?: boolean;
}

/**
 * Shared message data for public sharing
 */
export interface SharedMessage {
  content: string;
  createdAt: Date;
  id: string;
  role: string;
}

/**
 * Shared topic data returned by public API
 */
export interface SharedTopicData {
  agentId: string | null;
  agentMeta?: {
    avatar?: string | null;
    backgroundColor?: string | null;
    marketIdentifier?: string | null;
    /** Personal name; renderers resolve the label with `agentDisplayName`. */
    name?: string | null;
    slug?: string | null;
    title?: string | null;
  };
  groupId: string | null;
  groupMeta?: {
    avatar?: string | null;
    backgroundColor?: string | null;
    createdAt?: Date | null;
    members?: {
      avatar: string | null;
      backgroundColor: string | null;
      id: string;
      /** Personal name; renderers resolve the label with `agentDisplayName`. */
      name?: string | null;
      title: string | null;
    }[];
    title?: string | null;
    updatedAt?: Date | null;
    userId?: string | null;
  };
  shareId: string;
  title: string | null;
  topicId: string;
  visibility: ShareVisibility;
}

/**
 * Topic share info returned to the owner
 */
export interface TopicShareInfo {
  id: string;
  topicId: string;
  visibility: ShareVisibility;
}
