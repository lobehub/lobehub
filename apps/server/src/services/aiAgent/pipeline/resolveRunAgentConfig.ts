import { getUserDisabledToolIds, isOnDemandBuiltinTool } from '@lobechat/builtin-tools';
import { resolveSubAgentChatConfig } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import { type AgentConfigSnapshot, resolveAgentConfig } from '@lobechat/mecha';
import type {
  AgentModelOverride,
  LobeAgentAgencyConfig,
  LobeAgentChatConfig,
  MessageMapScope,
} from '@lobechat/types';
import {
  applicableAgentDeviceOverride,
  applyTopicModelToHeterogeneousProvider,
  getAutoPluginIds,
  getBuiltinOverrides,
  getPinnedPluginIds,
  resolveAgentAgencyConfig,
  resolveHeterogeneousModelOverride,
  withConversationMode,
} from '@lobechat/types';
import debug from 'debug';

import { TopicModel } from '@/database/models/topic';
import { UserModel } from '@/database/models/user';
import { WorkspaceUserSettingsModel } from '@/database/models/workspaceUserSettings';
import type { AgentConfigWithId } from '@/server/services/agent';
import { isResourceAuthorOrAdmin } from '@/server/services/resourcePermission';
import { isSandboxAvailableForUser } from '@/server/services/sandbox/availability';

import type { RunFacts } from '../runFacts';
import type { InternalExecAgentParams } from '../types';
import { preferredConversationMode } from './userTurnConversationMode';

const log = debug('lobe-server:ai-agent-service');

export interface ResolveRunAgentConfigDeps {
  db: LobeChatDatabase;
  /**
   * The run's models were opted in to share-visitor topics (see
   * `TopicModel.includesShareVisitors`), so its topic may be one.
   */
  includeShareVisitor?: boolean;
  resolveAgentConfigOrThrow: (
    identifier: string,
    runFacts?: Pick<RunFacts, 'userSettings'>,
  ) => Promise<AgentConfigWithId>;
  /** The turn's shared facts; the reply language comes from its settings read. */
  runFacts?: Pick<RunFacts, 'userSettings'>;
  userId: string;
  workspaceId?: string;
}

export interface ResolveRunAgentConfigInput {
  agentConfigSnapshot?: InternalExecAgentParams['agentConfigSnapshot'];
  appContext?: InternalExecAgentParams['appContext'];
  chatConfigOverride?: InternalExecAgentParams['chatConfigOverride'];
  /** Agent id or slug (agentId takes precedence at the call site). */
  identifier: string;
  instructions?: string;
  isolatedVisitorUserId?: string;
  modelOverride?: string;
  preserveThinkingOverride?: InternalExecAgentParams['preserveThinkingOverride'];
  providerOverride?: string;
  /**
   * The share visitor actually driving a shared-agent run. The service is
   * constructed as the share owner, so caller-scoped facts (the reply
   * language appended to the system role) must be read for this user instead.
   */
  shareVisitorUserId?: string;
  snapshotFollowsCallerDevice?: InternalExecAgentParams['snapshotFollowsCallerDevice'];
  throwIfExecutionAborted: (stage: string) => Promise<void>;
  toolModeOverride?: InternalExecAgentParams['toolModeOverride'];
}

export interface ResolvedRunAgentConfig {
  /**
   * The MUTABLE effective config for this run. Later stages keep appending to
   * `systemRole` (connector ownership notes, project instructions) and
   * `createOperation` must see those writes — do not clone.
   */
  agentConfig: AgentConfigWithId;
  agentSlug?: string | null;
  /** Agent id stamped on the assistant row (conversation-aware). */
  assistantAgentId: string;
  /** Library skills the agent set to `auto`, captured before pinned-id collapse. */
  autoSkillIds: string[];
  builtinOverrides: string[];
  canManageAgent: boolean;
  /** Agent id stamped on the user row (conversation-aware). */
  conversationAgentId: string;
  /** Tri-state disabled plugin identifiers, captured before pinned-id collapse. */
  disabledPluginIds: string[];
  isPublicWorkspaceAgent: boolean;
  memberDeviceOverride?: Pick<LobeAgentAgencyConfig, 'boundDeviceId' | 'executionTarget'>;
  /** Persistence-attribution agent id (Agent Signal marker aware). */
  persistAgentId: string;
  /** The actual executing agent row id resolved from id/slug. */
  resolvedAgentId: string;
  /**
   * Unnormalized stored `chatConfig` mode markers for Agent Share auto-grant
   * evaluation, decoupled from the forced Agent-mode upgrade applied to
   * `agentConfig.chatConfig` for runtime execution.
   */
  shareGrantChatConfig?: LobeAgentChatConfig;
}

export interface WorkspaceMemberOverrides {
  device?: Pick<LobeAgentAgencyConfig, 'boundDeviceId' | 'executionTarget'>;
  mode?: boolean;
  model?: AgentModelOverride;
}

/**
 * This caller's workspace-scoped execution / model / mode preferences for the
 * agent. They live in the dedicated per-(workspace, user) settings row and
 * never mutate the shared Agent config. Losing them is non-fatal: execution
 * falls back to the shared row.
 */
export const loadWorkspaceMemberOverrides = async (
  deps: Pick<ResolveRunAgentConfigDeps, 'db' | 'userId' | 'workspaceId'>,
  agentId: string,
): Promise<WorkspaceMemberOverrides> => {
  if (!deps.workspaceId) return {};
  try {
    const preference = await new WorkspaceUserSettingsModel(
      deps.db,
      deps.userId,
      deps.workspaceId,
    ).getPreference();
    return {
      device: preference.agentDeviceOverrides?.[agentId],
      mode: preference.agentModeOverrides?.[agentId],
      model: preference.agentModelOverrides?.[agentId],
    };
  } catch (error) {
    log('execAgent: failed to load caller workspace_user_settings preferences: %O', error);
    return {};
  }
};

/**
 * Author-or-admin, NOT the configuration flag: this value decides whether the
 * run ignores the member's own model / device / mode overrides, and a
 * collaborative builtin must keep honoring them — the client runtime resolves
 * the same distinction from authorship. Permission lookup failure is
 * fail-closed: applying member policy is safer than accidentally granting
 * shared-config semantics.
 */
export const resolveCanManage = async (
  deps: Pick<ResolveRunAgentConfigDeps, 'db' | 'userId'>,
  agentConfig: Pick<AgentConfigWithId, 'userId' | 'visibility'>,
  agentWorkspaceId: string | undefined,
  isPublicWorkspaceAgent: boolean,
): Promise<boolean> => {
  if (agentConfig.userId === deps.userId) return true;
  if (!isPublicWorkspaceAgent || !agentWorkspaceId) return false;
  try {
    return await isResourceAuthorOrAdmin({
      db: deps.db,
      meta: {
        userId: agentConfig.userId,
        visibility: agentConfig.visibility ?? 'public',
        workspaceId: agentWorkspaceId,
      },
      resourceType: 'agent',
      userId: deps.userId,
      workspaceId: agentWorkspaceId,
    });
  } catch (error) {
    log('execAgent: failed to resolve Agent management access: %O', error);
    return false;
  }
};

const loadUserLocale = async (
  deps: ResolveRunAgentConfigDeps,
  userId: string,
): Promise<string | undefined> => {
  try {
    // The turn's fact reader holds this user's settings row, whose general
    // config carries the same reply language the join below returns.
    if (deps.runFacts) {
      const settings = await deps.runFacts.userSettings(userId);
      const general = settings?.general as { responseLanguage?: string } | undefined;
      return general?.responseLanguage || undefined;
    }
    const userInfo = await UserModel.getInfoForAIGeneration(deps.db, userId);
    return userInfo.preferredReplyLanguage;
  } catch (error) {
    log('execAgent: failed to load user locale for agent config resolution: %O', error);
    return undefined;
  }
};

/**
 * Stages 1–2.5 of {@link AiAgentService.execAgent}: resolve the effective agent
 * configuration for this run.
 *
 * Gathers what the shared rules need from the server's own sources (the agent
 * row, the caller's workspace member overrides, author-or-admin access, the
 * user's reply language), runs `resolveAgentConfig` from `@lobechat/mecha` —
 * the same rules the client runtime applies — and then layers the per-call
 * intents only a run knows about: the member device override, callSubAgent
 * chatConfig patches, the IM `/mode` override, the persistence-attribution
 * agent ids and the per-call `instructions` systemRole append.
 */
export const resolveRunAgentConfig = async (
  deps: ResolveRunAgentConfigDeps,
  input: ResolveRunAgentConfigInput,
): Promise<ResolvedRunAgentConfig> => {
  const {
    appContext,
    chatConfigOverride,
    identifier,
    instructions,
    isolatedVisitorUserId,
    modelOverride,
    preserveThinkingOverride,
    providerOverride,
    shareVisitorUserId,
    throwIfExecutionAborted,
    toolModeOverride,
  } = input;

  // --- gather the snapshot ---
  const current = await deps.resolveAgentConfigOrThrow(identifier);
  if (
    isolatedVisitorUserId &&
    (current.userId !== deps.userId || current.workspaceId || deps.workspaceId)
  )
    throw new Error('Isolated visitor dispatch requires an owned personal agent');
  // Keep current identity/access metadata, but use the settings the dispatcher claimed.
  // An isolated snapshot replaces the row, rather than inheriting any omitted private fields.
  const row: AgentConfigWithId = input.agentConfigSnapshot
    ? {
        ...(!isolatedVisitorUserId && current),
        ...structuredClone(input.agentConfigSnapshot),
        ...(isolatedVisitorUserId && {
          agencyConfig: { executionTarget: 'none' as const },
          plugins: [],
          systemRole: '',
        }),
        id: current.id,
        slug: isolatedVisitorUserId ? null : current.slug,
        userId: current.userId,
        workspaceId: current.workspaceId,
        visibility: current.visibility,
      }
    : current;
  const resolvedAgentId = row.id;
  const agentWorkspaceId = row.workspaceId ?? deps.workspaceId;
  const isPublicWorkspaceAgent = !!agentWorkspaceId && row.visibility !== 'private';

  const scope = (appContext?.scope ?? undefined) as MessageMapScope | undefined;
  const [overrides, canManageAgent, userLocale, pageSandboxAvailable] = await Promise.all([
    input.agentConfigSnapshot
      ? // The snapshot decided model and mode; only the caller's device may still follow them.
        input.snapshotFollowsCallerDevice
        ? loadWorkspaceMemberOverrides(deps, resolvedAgentId).then(
            ({ device }): WorkspaceMemberOverrides => ({ device }),
          )
        : Promise.resolve({} as WorkspaceMemberOverrides)
      : loadWorkspaceMemberOverrides(deps, resolvedAgentId),
    resolveCanManage(deps, row, agentWorkspaceId, isPublicWorkspaceAgent),
    // A share visitor replies in their own language, not the owner's.
    loadUserLocale(deps, isolatedVisitorUserId ?? shareVisitorUserId ?? deps.userId),
    // The page agent edits through the sandbox; without one it would only fail.
    scope === 'page' ? isSandboxAvailableForUser(deps.db, deps.userId) : true,
  ]);

  // The caller's device preference layers onto the shared row BEFORE the
  // shared rules run, so a builtin runtime that pins its own execution target
  // (the onboarding agents set `executionTarget: 'none'`) still wins over a
  // saved member override when its `agencyConfig` is merged on top.
  const sharedSelectionPolicy = row.agencyConfig?.executionTargetSelectionPolicy;
  row.agencyConfig = resolveAgentAgencyConfig(row.agencyConfig, overrides.device, {
    canManage: canManageAgent,
    visibility: row.visibility,
    workspaceId: agentWorkspaceId,
  });

  const normalizedToolModeOverride =
    toolModeOverride === 'chat' ? ('agent' as const) : toolModeOverride;
  const preferredMode =
    normalizedToolModeOverride ??
    preferredConversationMode({
      canManage: canManageAgent,
      chatConfig: row.chatConfig,
    });
  const conversationMode =
    appContext?.topicId && !appContext.isSubAgent
      ? await new TopicModel(deps.db, deps.userId, deps.workspaceId, undefined, {
          includeShareVisitor: deps.includeShareVisitor || !!shareVisitorUserId,
        }).resolveConversationMode(appContext.topicId, preferredMode)
      : normalizedToolModeOverride;

  const snapshot: AgentConfigSnapshot = {
    agent: {
      name: row.name ?? null,
      slug: row.slug,
      title: row.title ?? null,
      userId: row.userId,
      virtual: (row as { virtual?: boolean | null }).virtual,
      visibility: row.visibility,
      workspaceId: agentWorkspaceId ?? null,
    },
    agentConfig: row,
    conversationMode,
    canManage: canManageAgent,
    // The shared resolver filters saved pins before composing runtime tools.
    // Give it the conversation's mode now; filtered pins cannot be recovered later.
    chatConfig: resolveSubAgentChatConfig(row.chatConfig, chatConfigOverride) ?? row.chatConfig,
    memberModelOverride: overrides.model,
    slug: row.slug ?? undefined,
    userLocale,
  };

  // Preserve the stored mode markers before `resolveAgentConfig` and
  // `withConversationMode` upgrade `agentConfig.chatConfig` to Agent mode for
  // execution: Agent Share `autoGrantAgentTools` must evaluate the creator's
  // stored mode rather than silently widening legacy explicit Chat-mode shares.
  const rawChatConfig = row.chatConfig ? { ...row.chatConfig } : undefined;

  // --- shared rules ---
  const resolved = resolveAgentConfig(
    {
      agentId: resolvedAgentId,
      groupId: appContext?.groupId ?? undefined,
      isSubAgent: appContext?.isSubAgent,
      modelOverride: {
        ...(modelOverride ? { model: modelOverride } : {}),
        ...(providerOverride ? { provider: providerOverride } : {}),
      },
      pageAgentUnavailable: !pageSandboxAvailable,
      scope,
    },
    snapshot,
  );

  // Capture disabled identifiers off the row before the resolved config
  // collapses plugins to pinned ids: they later filter the auto-discovery
  // candidate pool so a disabled plugin can't be rediscovered.
  const builtinOverrides = getBuiltinOverrides(row.plugins);
  const disabledPluginIds = getUserDisabledToolIds(row.plugins, resolved.chatConfig);
  // Same for the explicit `auto` entries: a library skill is opt-in per agent,
  // so the skill pool needs the ones this agent opted into without pinning.
  const autoSkillIds = [
    ...getAutoPluginIds(row.plugins),
    ...getPinnedPluginIds(row.plugins).filter(isOnDemandBuiltinTool),
  ];

  // One mutable object from here on — later stages append to `systemRole` and
  // `createOperation` must see those writes.
  const agentConfig: AgentConfigWithId = Object.assign(row, resolved.agentConfig, {
    chatConfig: resolved.chatConfig,
    plugins: resolved.plugins,
  });

  // Task overrides must reach the external runtime before topic snapshotting.
  // Updating only agentConfig.model leaves the CLI using the assignee's model.
  // An Agent-row wrapper snapshot (a runtime ID such as `codex/openai`, or an
  // ordinary chat model) is not a CLI model; applying it would force `--model`
  // or rewrite an API binding, so only a runtime-compatible pair applies.
  const heterogeneousProvider = agentConfig.agencyConfig?.heterogeneousProvider;
  const heterogeneousModelOverride =
    heterogeneousProvider && modelOverride
      ? resolveHeterogeneousModelOverride(heterogeneousProvider, {
          model: modelOverride,
          provider: providerOverride,
        })
      : undefined;
  if (heterogeneousProvider && heterogeneousModelOverride) {
    agentConfig.agencyConfig = {
      ...agentConfig.agencyConfig,
      heterogeneousProvider: applyTopicModelToHeterogeneousProvider(
        heterogeneousProvider,
        heterogeneousModelOverride,
      ),
    };
  }

  // --- per-call intents the shared rules do not know ---
  // callSubAgent thinking / reasoning-effort overrides. A virtual sub-agent
  // executes the same agent row, so `agentConfig.chatConfig` here IS the
  // parent's chatConfig — merging the `agencyConfig.subagent.chatConfig`
  // patch over it yields the sub-agent's effective config.
  if (chatConfigOverride) {
    agentConfig.chatConfig =
      resolveSubAgentChatConfig(agentConfig.chatConfig, chatConfigOverride) ??
      agentConfig.chatConfig;
    // Keep the raw override so the LLM context hints can re-apply explicit
    // sub-agent reasoning choices over the user's model-instance defaults —
    // the merged chatConfig alone can't distinguish them from stale agent
    // values, which the reasoning-config migration ignores.
    agentConfig.subAgentChatConfigOverride = chatConfigOverride;
  }
  if (preserveThinkingOverride !== undefined)
    agentConfig.preserveThinkingOverride = preserveThinkingOverride;

  // Builtin and sub-agent patches can also declare a mode. The conversation
  // switch wins for the final context just as it does for saved pin selection.
  if (conversationMode)
    agentConfig.chatConfig = withConversationMode(agentConfig.chatConfig, conversationMode);

  const shareGrantChatConfig: LobeAgentChatConfig | undefined =
    agentConfig.chatConfig?.toolMode === 'custom'
      ? agentConfig.chatConfig
      : {
          ...agentConfig.chatConfig,
          enableAgentMode: rawChatConfig?.enableAgentMode,
          toolMode: rawChatConfig?.toolMode,
        };

  // Persistence-attribution agent id. Background Agent Signal runs (memory /
  // skill / self-reflection) execute under a builtin slug, so `resolvedAgentId`
  // is the builtin agent — but the run's persisted messages, like its operation
  // row (createOperation appContext.agentId) and receipts, must attribute to the
  // reviewed *user* agent carried on `marker.agentId`. Ordinary runs (no marker)
  // fall back to the executing agent. Tools / systemRole / skills / agent
  // documents stay keyed on `resolvedAgentId`.
  const persistAgentId = appContext?.agentSignal?.agentId ?? resolvedAgentId;
  const conversationAgentId = appContext?.conversationAgentId ?? persistAgentId;
  const assistantAgentId = appContext?.conversationAgentId ? resolvedAgentId : persistAgentId;

  log(
    'execAgent: got agent config for %s (id: %s), model: %s, provider: %s',
    identifier,
    resolvedAgentId,
    agentConfig.model,
    agentConfig.provider,
  );

  await throwIfExecutionAborted('agent configuration');

  // 2.5. Append additional instructions to agent's systemRole
  if (instructions) {
    agentConfig.systemRole = agentConfig.systemRole
      ? `${agentConfig.systemRole}\n\n${instructions}`
      : instructions;
    log('execAgent: appended additional instructions to systemRole');
  }

  return {
    agentConfig,
    agentSlug: row.slug,
    assistantAgentId,
    autoSkillIds,
    builtinOverrides,
    canManageAgent,
    conversationAgentId,
    disabledPluginIds,
    isPublicWorkspaceAgent,
    memberDeviceOverride: applicableAgentDeviceOverride(overrides.device, {
      selectionPolicy: sharedSelectionPolicy,
      visibility: row.visibility,
      workspaceId: agentWorkspaceId,
    }),
    persistAgentId,
    resolvedAgentId,
    shareGrantChatConfig,
  };
};
