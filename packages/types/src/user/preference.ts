import type { PartialDeep } from 'type-fest';
import { z } from 'zod';

import type { DeviceExecutionTarget } from '../agent/agencyConfig';
import type { AgentModelOverride } from '../agent/modelSelection';
import type { FavoriteModel } from '../favoriteModel';
import type { HeteroPermissionModeDir } from '../heteroPermissionMode';
import type { Plans } from '../subscription';
import type { TopicGroupMode, TopicSortBy } from '../topic';
import type { UserAgentOnboarding } from './agentOnboarding';
import type { UserOnboarding } from './onboarding';
import type { UserSettings } from './settings';
import type { NotificationSettings } from './settings/notification';

/**
 * Per-agent override for the device execution decision. Stored on
 * `workspace_user_settings.preference.agentDeviceOverrides` (see
 * {@link WorkspaceUserPreference}) and merged over `agents.agencyConfig` at
 * read time so each workspace member's Cloud Sandbox / workspace-device /
 * local-machine choice is independent — one member's pick never traps
 * another. See `resolveAgencyConfig` in
 * `packages/types/src/agent/agencyConfig.ts` for the merge implementation.
 *
 * Routing fields only, deliberately: `executionTarget`, `boundDeviceId`, and
 * the two `localSandbox*` fields (which qualify *this member's* local execution
 * — how hard their own machine is fenced is theirs to decide).
 * `heterogeneousProvider`, `verifyRubricId`, and `workingDirByDevice` remain
 * agent-shared because they describe *what the agent is*, not *how this user
 * routes it*.
 */
export interface AgentDeviceOverride {
  boundDeviceId?: string;
  executionTarget?: DeviceExecutionTarget;
  localSandbox?: boolean;
  localSandboxNetwork?: boolean;
  /**
   * Set only by an explicit "Only me" pick. On a public Workspace Agent an
   * override without it predates that choice and stays dormant, so members do
   * not silently drift off the shared environment again.
   */
  scope?: 'self';
}

/**
 * Per-user preferences that only make sense inside a specific workspace.
 *
 * Stored in its own DB table (`workspace_user_settings`, PK
 * `(workspace_id, user_id)`) — the workspace-scoped counterpart to
 * `user_settings`. The dedicated table lets:
 *   - workspace / user delete cascade take out every trace in one shot;
 *   - member-list queries stay leak-free (they hit `workspace_members`, not
 *     this table);
 *   - the "workspace-scoped user preference" boundary be obvious at the
 *     schema layer.
 *
 * A single jsonb `preference` column holds this shape today (matches how
 * `users.preference` scales); if a future family grows large enough to
 * deserve its own column (à la `user_settings.hotkey` / `user_settings.tts`),
 * split it out at that point.
 */
/**
 * Per-user sidebar layout config for one workspace. Mirrors the two
 * client-side `status.workspace.*` overlay fields that are worth syncing
 * across devices; expansion state stays device-local.
 */
export interface SidebarLayoutPreference {
  /** Section keys hidden from the sidebar (customize-sidebar "Hide"). */
  hiddenSections?: string[];
  /** Full sidebar item order, including the flex-spacer sentinel. */
  items?: string[];
}

export interface WorkspaceUserPreference {
  agentDeviceOverrides?: Record<string /* agentId */, AgentDeviceOverride>;
  /** Personal model choices for workspace agents that allow member selection. */
  agentModelOverrides?: Record<string /* agentId */, AgentModelOverride>;
  /** Per-member Agent/Chat runtime mode for shared workspace agents. */
  agentModeOverrides?: Record<string /* agentId */, boolean>;
  /**
   * The Claude Code permission mode this member last picked per directory (see
   * `HeteroPermissionModeDir`), which a new topic there starts in. Written only
   * through `workspaceUserSettings.setHeteroPermissionModeDir`.
   */
  heteroPermissionModeDirs?: HeteroPermissionModeDir[];
  /**
   * Directories (`getWorktreeModeKey`) where this member last left the Codex
   * Plan switch on, which a new Codex topic there starts with. Most recent
   * first and capped; written only through `workspaceUserSettings.setHeteroPlanModeDir`.
   */
  heteroPlanModeDirs?: string[];
  /**
   * This member's notification preferences for workspace-scoped scenarios
   * (the `workspace` category of the scenario registry). Same shape as the
   * personal `user_settings.notification` bag; missing = every workspace
   * notification enabled. Workspace notifications consult only this bag —
   * personal notification settings no longer apply to them.
   */
  notification?: NotificationSettings;
  /**
   * Per-member sidebar sections layout (order + hidden sections). Written as
   * a complete object on every update — partial patches would drop the
   * sibling field through the model's top-level merge.
   */
  sidebar?: SidebarLayoutPreference;
  /**
   * Explicit per-member sidebar membership for workspace Agents / chat groups
   * (itemId -> visible). The workspace sidebar is a shared structure, so every
   * item a member can see is listed by default; an entry here is that member's
   * personal opt-out (`false`) or an explicit re-show of something the legacy
   * hidden-id list removed. An explicit entry always wins over that list.
   */
  sidebarAgentVisibilityOverrides?: Record<string /* itemId */, boolean>;
  /**
   * Per-member folder assignment for sidebar items.
   *
   * @deprecated Folder membership is workspace-shared again — it lives on the
   *   `agents.sessionGroupId` / `chat_groups.groupId` columns. Existing keys
   *   are ignored; nothing reads or writes this map.
   */
  sidebarGroupAssignments?: Record<string /* itemId */, string | null>;
  /**
   * Sidebar agents/chat-groups the caller removed from their own sidebar
   * before ownership-based workspace defaults were introduced. Retained for
   * backward compatibility; new workspace writes use
   * `sidebarAgentVisibilityOverrides`. Personal mode still uses this list.
   */
  sidebarHiddenAgentIds?: string[];
  /**
   * Sidebar folders (Categories) the caller removed from their own sidebar in
   * this workspace. Folders themselves are shared, so this is the personal
   * mask over them: absent id = shown. Hiding a folder hides the whole
   * section, its items included — they stay reachable from the agents list.
   */
  sidebarHiddenGroupIds?: string[];
  /**
   * Whether this member's sidebar was set up from the workspace once. The
   * server does it the first time the member's preference is read:
   * - a member who joined before team pins were retired keeps the team pins
   *   (public rows with the shared `pinned` column) as their own pins;
   * - anyone else gets the workspace's recommended Agents
   *   (`settings.sidebar.recommendedAgentIds`) added to their sidebar,
   *   unpinned, through `sidebarAgentVisibilityOverrides`.
   * Nothing is written while there is nothing to add, so a later list still
   * reaches the member. Changes to the list never reach a member set up before.
   */
  sidebarInitialized?: boolean;
  /**
   * Agents / chat groups pinned in this member's merged workspace "Agents"
   * section, in the member's own order. Personal: it never changes another
   * member's sidebar. A member who joined before team pins were retired has
   * them copied in once (see `sidebarInitialized`); after that the member
   * alone decides what it holds. A private row's own `pinned` column is read
   * as this member's pin too, since only its creator can see it.
   */
  sidebarPinnedItemIds?: string[];
  /**
   * Per-member pins for sidebar items.
   *
   * @deprecated Pinning is workspace-shared again — it lives on the
   *   `agents.pinned` / `chat_groups.pinned` columns. Existing keys are
   *   ignored; nothing reads or writes this map.
   */
  sidebarPinnedOverrides?: Record<string /* itemId */, boolean>;
  /**
   * Topic sidebars list only the topics this member created.
   *
   * @deprecated The filter is a device-local, per-agent choice now
   *   (`systemStatus.topicOnlyMineByAgent`). Existing values are ignored;
   *   nothing reads or writes this key.
   */
  topicOnlyMine?: boolean;
  /**
   * Directories (`<deviceId>::<path>`, see `getWorktreeModeKey`) where this
   * member keeps the composer's "New worktree" switch on, most recent first and
   * capped. Written only through `workspaceUserSettings.setWorktreeModeDir`,
   * which applies the cap server-side.
   */
  worktreeModeDirs?: string[];
}

export interface LobeUser {
  avatar?: string;
  bio?: string | null;
  email?: string | null;
  firstName?: string | null;
  fullName?: string | null;
  id: string;
  interests?: string[];
  latestName?: string | null;
  username?: string | null;
}

export const UserGuideSchema = z.object({
  /**
   * Pages and Resources were merged into Docs; set once the notice is acknowledged
   */
  docsMerged: z.boolean().optional(),

  /**
   * Move the settings button to the avatar dropdown
   */
  moveSettingsToAvatar: z.boolean().optional(),

  /**
   * Topic Guide
   */
  topic: z.boolean().optional(),

  /**
   * tell user that uploaded files can be found in knowledge base
   */
  uploadFileInKnowledgeBase: z.boolean().optional(),

  whatsNew: z.array(z.string()).optional(),
});

export type UserGuide = z.infer<typeof UserGuideSchema>;

export const UserLabSchema = z.object({
  /**
   * @deprecated Agent identity left Labs and is always available. Kept so a write
   * from an older released client is not stripped by the schema.
   */
  enableAgentIdentity: z.boolean().optional(),
  /**
   * enable graph runtime configuration for agents
   */
  enableAgentGraphConfig: z.boolean().optional(),
  /**
   * @deprecated Artifact deployment left Labs and is always available. Kept so a write
   * from an older released client is not stripped by the schema.
   */
  enableArtifactDeployment: z.boolean().optional(),
  /**
   * edit workspace pages together in a live collaboration room
   */
  enablePageCollab: z.boolean().optional(),
  /**
   * run Claude Code hetero sessions through the Claude Agent SDK instead of CLI spawn
   */
  enableClaudeCodeSdk: z.boolean().optional(),
  /**
   * run Codex hetero sessions through codex app-server instead of one-shot CLI spawn
   */
  enableCodexAppServer: z.boolean().optional(),
  /**
   * enable displaying two desktop tabs side by side
   */
  enableDesktopSplitView: z.boolean().optional(),
  /**
   * @deprecated the local session import is now always available (desktop only); kept so
   * stored preferences still parse
   */
  enableHeteroSessionImport: z.boolean().optional(),
  /**
   * send the calls that the API service in Go has too to that one instead of tRPC
   */
  enableGoApi: z.boolean().optional(),
  /**
   * enable multi-agent group chat mode
   */
  enableGroupChat: z.boolean().optional(),
  /**
   * enable the iMessage channel (BlueBubbles Desktop bridge)
   */
  enableImessage: z.boolean().optional(),
  /**
   * @deprecated The chat input always uses the rich editor; paste conversion moved to
   * `settings.general.enablePasteAutoConvert`. Kept so a write from an older released
   * client is not stripped by the schema, and to seed that setting for users who had it off.
   */
  enableInputMarkdown: z.boolean().optional(),
  /**
   * @deprecated Message text selection actions left Labs and are always on. Kept so a
   * write from an older released client is not stripped by the schema.
   */
  enableMessageTextSelectionActions: z.boolean().optional(),
  /**
   * @deprecated Integrations left Labs and is always shown. Kept so a write
   * from an older released client is not stripped by the schema.
   */
  enableIntegrations: z.boolean().optional(),
  /**
   * nightly review: once a night, look back at each active agent's day, save the tool workflows
   * it keeps repeating as skills, remember lasting preferences and suggest prompt changes. On
   * unless explicitly `false` — unlike `enableSelfLearning`, which stays opt-in because it runs a
   * model on every message. An explicit `enableSelfLearning: false` keeps only the skill saving.
   * It left Labs: the switch is in the memory settings, and the stored key stays the same.
   */
  enableNightlyReview: z.boolean().optional(),
  /**
   * @deprecated OAuth apps left Labs and are always shown. Kept so a write from an
   * older released client is not stripped by the schema.
   */
  enableOAuthApps: z.boolean().optional(),
  /**
   * @deprecated Projects left Labs and are always available. Kept so a write
   * from an older released client is not stripped by the schema.
   */
  enableProjects: z.boolean().optional(),
  /**
   * self-evolving: inject what was learned (the user's rules and each agent's own lessons) into
   * runs, and show it under memory and on each agent's self-learning page. The former separate
   * "my rules" switch (`enableMemoryRules`) is folded into this one.
   */
  enableSelfLearning: z.boolean().optional(),
  /**
   * enable the task delivery-acceptance (verify) config UI on the task detail
   */
  enableTaskVerify: z.boolean().optional(),
  /**
   * @deprecated Saving a turn as an eval case was removed. Kept so a write from an
   * older released client is not stripped by the schema.
   */
  enableEvalCapture: z.boolean().optional(),
  /**
   * show "Report a problem" in the topic menu, which sends where the topic is
   * (its ids and the client environment) to the support team
   */
  enableTopicBugReport: z.boolean().optional(),
  /**
   * always show the composer's context usage ring, and offer the `/context` panel in topics
   * of the Go engine. When off, the ring appears once more than half of the window is used.
   */
  showContextUsage: z.boolean().optional(),
  /** Show configuration controls only. Execution follows the shared agent and topic. */
  showHarnessSettings: z.boolean().optional(),
  /** @deprecated Legacy client preference. Goals are available to everyone. */
  enableGoals: z.boolean().optional(),
  /** @deprecated Legacy alias for the Goals lab preference. */
  enableTopicAcceptance: z.boolean().optional(),
  /**
   * @deprecated Remote port links left Labs and are always available. Kept so a write
   * from an older released client is not stripped by the schema.
   */
  enableDeviceTunnel: z.boolean().optional(),
  enableDeviceStreaming: z.boolean().optional(),
});

export type UserLab = z.infer<typeof UserLabSchema>;

/** Automation switches for the GitHub integration. Every switch defaults to on. */
export interface GithubIntegrationPreference {
  /** Merging a linked pull request accepts its acceptance. */
  acceptOnMerge?: boolean;
  /** Post a LobeHub comment (acceptance + conversation links) on pull requests in private repositories. Default on. */
  commentOnPrivateRepositories?: boolean;
  /** Same for public repositories. Default off: a public thread is not the place for internal links. */
  commentOnPublicRepositories?: boolean;
  /** A failing check wakes the agent that opened the pull request. */
  wakeOnCiFailure?: boolean;
  /** Review feedback (changes requested, comments) wakes the agent. */
  wakeOnReview?: boolean;
}

export interface UserIntegrationPreference {
  github?: GithubIntegrationPreference;
}

export const GithubIntegrationPreferenceSchema = z.object({
  acceptOnMerge: z.boolean().optional(),
  commentOnPrivateRepositories: z.boolean().optional(),
  commentOnPublicRepositories: z.boolean().optional(),
  wakeOnCiFailure: z.boolean().optional(),
  wakeOnReview: z.boolean().optional(),
});

export const UserIntegrationPreferenceSchema = z.object({
  github: GithubIntegrationPreferenceSchema.optional(),
});

/**
 * Per-user preferences across all of the user's workspaces — the user-level
 * counterpart to {@link WorkspaceUserPreference}, which holds preferences inside
 * one workspace. Workspaces are shared; how a user arranges them is not.
 */
export interface UserWorkspacePreference {
  /**
   * The user's own order of the workspace rail, as workspace ids. The personal
   * space is pinned on top and never listed. Workspaces missing here (newly
   * joined or created) follow in the server's order; ids of workspaces the user
   * left are skipped on read and dropped on the next write.
   */
  order?: string[];
}

export interface UserPreference {
  /** Last-used app for "Open working directory in…" split button. Empty/unknown values fall back to platform default. */
  defaultOpenInApp?: string;
  /**
   * disable markdown rendering in chat input editor
   * @deprecated Use lab.enableInputMarkdown instead
   */
  disableInputMarkdownRender?: boolean;
  /**
   * Keys of the cards this user closed for good (a delivered Coding Plan's sidebar card, say),
   * shared by every client of the account. Written only through
   * `UserModel.addDismissedCards`; deliberately absent from {@link UserPreferenceSchema} for the
   * same reason as `islandDismissals`.
   */
  dismissedCards?: string[];
  /**
   * Models starred in the model switch panel, newest first. One list per account, shared by the
   * personal space and every workspace: starring is the user's habit, and the panel lists only the
   * favorites the current space can use. Written only through `user.setFavoriteModel`;
   * deliberately absent from {@link UserPreferenceSchema} for the same reason as
   * `islandDismissals`.
   */
  favoriteModels?: FavoriteModel[];
  /**
   * CSS font-family value used as the global default UI font.
   * Empty or whitespace-only values fall back to the application font stack.
   */
  fontFamily?: string;
  guide?: UserGuide;
  /**
   * Personal-mode counterpart of {@link WorkspaceUserPreference.heteroPermissionModeDirs};
   * written only through `user.setHeteroPermissionModeDir`, absent from the
   * schema for the same reason as `worktreeModeDirs`.
   */
  heteroPermissionModeDirs?: HeteroPermissionModeDir[];
  /**
   * Personal-mode counterpart of {@link WorkspaceUserPreference.heteroPlanModeDirs};
   * written only through `user.setHeteroPlanModeDir`, absent from the schema
   * for the same reason as `worktreeModeDirs`.
   */
  heteroPlanModeDirs?: string[];
  hideSyncAlert?: boolean;
  /**
   * lab experimental features
   */
  /**
   * Per-integration automation switches, edited on Settings → Integrations.
   * Absent keys mean "on": the closed loop is the default, the switch is the
   * opt-out.
   */
  integration?: UserIntegrationPreference;
  /**
   * Keys of the goal asks this user dismissed from the approval island, shared
   * by every client of the account. Written only through
   * `UserModel.addIslandDismissals`; deliberately absent from
   * {@link UserPreferenceSchema}, because `updatePreference` sends the whole
   * object and replaces arrays, so a stale client would overwrite keys
   * another client added.
   */
  islandDismissals?: string[];
  lab?: UserLab;
  /**
   * Last active workspace id. Used on cloud to land the user back in the
   * workspace they last used when they open `/` — `null` means personal
   * context. Stored as id (not slug) so workspace renames don't invalidate it.
   */
  lastWorkspaceId?: string | null;
  /**
   * How a project's topic sidebar groups its topics. Kept apart from
   * `topicGroupMode` because a project spans agents and devices: it defaults to
   * grouping by agent, and its choice must not leak into single-agent lists.
   */
  projectTopicGroupMode?: TopicGroupMode;
  /**
   * Personal-mode counterpart of
   * {@link WorkspaceUserPreference.sidebarHiddenAgentIds}: agents/chat-groups
   * removed from the personal sidebar via the View All page.
   */
  sidebarHiddenAgentIds?: string[];
  /**
   * Personal-mode counterpart of
   * {@link WorkspaceUserPreference.sidebarHiddenGroupIds}: folders
   * (Categories) hidden from the personal sidebar via Category Management.
   */
  sidebarHiddenGroupIds?: string[];
  /**
   * Personal-mode order of the pinned Agents / chat groups at the top of the
   * sidebar, set by drag and drop. Written only through
   * `home.updatePinnedOrder`; deliberately absent from
   * {@link UserPreferenceSchema} for the same reason as `islandDismissals`.
   */
  sidebarPinnedOrder?: string[];
  /**
   * @deprecated Use settings.general.telemetry instead
   */
  telemetry?: boolean | null;
  /**
   * CSS font-family value used by the desktop built-in terminal.
   * Empty or whitespace-only values fall back to the application code font.
   */
  terminalFontFamily?: string;
  topicGroupMode?: TopicGroupMode;
  /**
   * whether to include completed topics in the topic list
   */
  topicIncludeCompleted?: boolean;
  /**
   * Whether a running topic row shows its elapsed run time next to the spinner.
   * Turning it off gives the title the width the timer took.
   */
  topicShowRunningTime?: boolean;
  topicSortBy?: TopicSortBy;
  /**
   * whether to use cmd + enter to send message
   */
  useCmdEnterToSend?: boolean;
  /** This user's own view over the workspaces they belong to. */
  workspace?: UserWorkspacePreference;
  /**
   * Personal-mode counterpart of {@link WorkspaceUserPreference.worktreeModeDirs}.
   * Written only through `user.setWorktreeModeDir`; deliberately absent from
   * {@link UserPreferenceSchema} for the same reason as `islandDismissals` —
   * `updatePreference` deep-merges arrays by index, which would scramble it.
   */
  worktreeModeDirs?: string[];
}

export type ReferralStatusString =
  'pending_reward' | 'registered' | 'suspected' | 'rewarded' | 'revoked';

export interface UserInitializationState {
  agentOnboarding?: UserAgentOnboarding;
  avatar?: string;
  bio?: string | null;
  canEnablePWAGuide?: boolean;
  canEnableTrace?: boolean;
  /** Account creation time in ms since epoch. */
  createdAt?: number;
  email?: string;
  firstName?: string;
  fullName?: string;
  hasConversation?: boolean;
  interests?: string[];
  isFreePlan?: boolean;
  /** @deprecated Use onboarding field instead */
  isOnboard?: boolean;
  lastName?: string;
  onboarding?: UserOnboarding;
  preference: UserPreference;
  /**
   * Referral lifecycle status for the current user (invitee side).
   */
  referralStatus?: ReferralStatusString;
  settings: PartialDeep<UserSettings>;
  subscriptionPlan?: Plans;
  userId?: string;
  username?: string;
}

export const OAuthAccountSchema = z.object({
  provider: z.string(),
  providerAccountId: z.string(),
});

/** The passkeys of the account that an app can ask the system for. */
export interface UserPasskeys {
  passkeys: {
    /** ID of the credential */
    id: string;
    name: string;
  }[];
  /** The domain they are bound to. None when the server does not know its own. */
  rpId?: string;
}

/**
 * SSO Provider info displayed in profile page
 */
export interface SSOProvider {
  /** Local Better Auth account row ID, used for account operations (not the provider subject). */
  accountId?: string;
  email?: string;
  /** Expiration time - Date for better-auth */
  expiresAt?: Date | number | null;
  provider: string;
  providerAccountId: string;
}

export const UserPreferenceSchema = z
  .object({
    defaultOpenInApp: z.string().optional(),
    fontFamily: z.string().optional(),
    guide: UserGuideSchema.optional(),
    hideSyncAlert: z.boolean().optional(),
    integration: UserIntegrationPreferenceSchema.optional(),
    lab: UserLabSchema.optional(),
    lastWorkspaceId: z.string().nullish(),
    projectTopicGroupMode: z
      .enum(['byTime', 'byProject', 'flat', 'byStatus', 'byAgent', 'byDevice'])
      .optional(),
    sidebarHiddenAgentIds: z.array(z.string()).optional(),
    sidebarHiddenGroupIds: z.array(z.string()).optional(),
    terminalFontFamily: z.string().optional(),
    telemetry: z.boolean().nullable(),
    topicGroupMode: z
      .enum(['byTime', 'byProject', 'flat', 'byStatus', 'byAgent', 'byDevice'])
      .optional(),
    topicIncludeCompleted: z.boolean().optional(),
    topicShowRunningTime: z.boolean().optional(),
    topicSortBy: z.enum(['createdAt', 'updatedAt']).optional(),
    useCmdEnterToSend: z.boolean().optional(),
    workspace: z.object({ order: z.array(z.string()).optional() }).optional(),
  })
  .partial();
