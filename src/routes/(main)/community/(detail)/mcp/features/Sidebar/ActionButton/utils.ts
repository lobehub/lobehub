import { INBOX_SESSION_ID } from '@lobechat/const';
import { getPluginMode, upsertPluginMode } from '@lobechat/types';

import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useAgentStore } from '@/store/agent';
import { builtinAgentSelectors } from '@/store/agent/selectors';

export const AUTO_INSTALL_PARAM = 'autoInstall';

export const isAutoInstallRequested = (searchParams: URLSearchParams): boolean => {
  const value = searchParams.get(AUTO_INSTALL_PARAM);
  return value === '1' || value === 'true';
};

export interface BuildTryInChatUrlParams {
  activeWorkspaceSlug?: string | null;
  message?: string;
}

/**
 * Build a workspace-aware `/agent/inbox` URL with an optional `message` query
 * param consumed by `MessageFromUrl`.
 */
export const buildTryInChatUrl = ({
  activeWorkspaceSlug,
  message,
}: BuildTryInChatUrlParams): string => {
  const basePath = `/agent/${INBOX_SESSION_ID}`;
  const trimmed = message?.trim();
  const params = new URLSearchParams();

  if (trimmed) {
    params.set('message', trimmed);
  }

  const query = params.toString();
  const target = query ? `${basePath}?${query}` : basePath;

  return buildWorkspaceAwarePath(target, activeWorkspaceSlug);
};

export interface EnsureInboxPluginEnabledParams {
  canEdit: boolean;
  identifier?: string;
  isLogin?: boolean;
}

export interface EnsureInboxPluginEnabledResult {
  enabled: boolean;
  updated: boolean;
}

/**
 * Ensure `identifier` is pinned on the default inbox agent without duplicating
 * existing entries or clobbering other plugins. Gracefully skips when the user
 * lacks edit permission or is not signed in.
 */
export const ensureInboxPluginEnabled = async ({
  canEdit,
  identifier,
  isLogin,
}: EnsureInboxPluginEnabledParams): Promise<EnsureInboxPluginEnabledResult> => {
  if (!identifier || !canEdit || !isLogin) {
    return { enabled: false, updated: false };
  }

  let agentState = useAgentStore.getState();
  let inboxAgentId = builtinAgentSelectors.inboxAgentId(agentState);

  if (!inboxAgentId || !agentState.agentMap[inboxAgentId]) {
    try {
      await agentState.refreshBuiltinAgent(INBOX_SESSION_ID);
    } catch {
      return { enabled: false, updated: false };
    }

    agentState = useAgentStore.getState();
    inboxAgentId = builtinAgentSelectors.inboxAgentId(agentState);
  }

  if (!inboxAgentId) {
    return { enabled: false, updated: false };
  }

  const currentPlugins = agentState.agentMap[inboxAgentId]?.plugins;
  if (getPluginMode(currentPlugins, identifier) === 'pinned') {
    return { enabled: true, updated: false };
  }

  const nextPlugins = upsertPluginMode(currentPlugins, identifier, 'pinned') as unknown as string[];

  try {
    await agentState.updateAgentConfigById(
      inboxAgentId,
      { plugins: nextPlugins },
      { showErrorMessage: false },
    );
    return { enabled: true, updated: true };
  } catch {
    return { enabled: false, updated: false };
  }
};

export type AutoInstallDecision = 'wait' | 'skip' | 'install';

export interface ResolveAutoInstallActionParams {
  canCreate: boolean;
  canEdit: boolean;
  hasAutoInstallParam: boolean;
  identifier?: string;
  installed: boolean;
  isAuthenticated: boolean;
  isAuthLoading: boolean;
  isCloudMcp: boolean;
  isInstalledPluginsConfirmed: boolean;
  isLogin?: boolean;
}

/**
 * Decide whether `?autoInstall=1` on `/community/mcp/:id` should wait for
 * prerequisites, skip (and clear the param), or start installation.
 */
export const resolveAutoInstallAction = ({
  canCreate,
  canEdit,
  hasAutoInstallParam,
  identifier,
  installed,
  isAuthLoading,
  isAuthenticated,
  isCloudMcp,
  isInstalledPluginsConfirmed,
  isLogin,
}: ResolveAutoInstallActionParams): AutoInstallDecision => {
  if (!hasAutoInstallParam || !identifier) return 'skip';

  // Wait until the app knows whether the visitor is signed in so we don't drop
  // `?autoInstall=1` during initial auth hydration right after sign-up.
  if (isLogin === undefined) return 'wait';
  if (!isLogin) return 'skip';

  if (isAuthLoading || (!installed && !isInstalledPluginsConfirmed)) return 'wait';
  if (!canCreate || !canEdit) return 'skip';
  if (installed) return 'skip';

  // Never trigger an unsolicited Market OAuth modal / popup on page load.
  if (isCloudMcp && !isAuthenticated) return 'skip';

  return 'install';
};
