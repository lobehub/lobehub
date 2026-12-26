import { isCollaborativeBuiltinAgentRow } from '@lobechat/builtin-agents';
import type {
  AgentItem,
  AgentModelOverride,
  HeterogeneousProviderConfig,
  LobeAgentAgencyConfig,
} from '@lobechat/types';
import {
  applyMemberModelOverrideToHeterogeneousProvider,
  resolveEffectiveMemberModelOverride,
} from '@lobechat/types';

import { getRuntimeCanManageAgent } from '@/helpers/agentManagementAccess';
import { getAgentStoreState } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors, workspaceUserSettingsSelectors } from '@/store/user/selectors';

interface CallerHeterogeneousProviderSources {
  agencyConfig?: Pick<LobeAgentAgencyConfig, 'heterogeneousProvider' | 'modelSelectionPolicy'>;
  agent?: Pick<Partial<AgentItem>, 'slug' | 'virtual' | 'visibility' | 'workspaceId'>;
  /** Author or Workspace admin (see `getRuntimeCanManageAgent` / `useAgentManagementAccess`). */
  canManage: boolean;
  memberOverride?: AgentModelOverride;
}

/**
 * The heterogeneous provider this caller's runs use before any topic pin: the
 * shared Agent config, with the caller's own model choice applied when they are
 * a member of a public Workspace Agent in member-selection mode.
 *
 * Mirrors the server (`@lobechat/mecha` `resolveAgentConfig`), which decides
 * manager vs member as author-or-admin too.
 */
export const resolveCallerHeterogeneousProvider = ({
  agent,
  agencyConfig,
  canManage,
  memberOverride,
}: CallerHeterogeneousProviderSources): HeterogeneousProviderConfig | undefined => {
  const shared = agencyConfig?.heterogeneousProvider;
  if (!shared) return undefined;

  const override = resolveEffectiveMemberModelOverride(
    {
      agencyConfig,
      canManage,
      personalModelSelection: isCollaborativeBuiltinAgentRow(agent ?? {}),
      visibility: agent?.visibility,
      workspaceId: agent?.workspaceId,
    },
    memberOverride,
  );

  return applyMemberModelOverrideToHeterogeneousProvider(shared, override);
};

/** Non-reactive read for store actions (new-topic snapshots). */
export const getCallerHeterogeneousProvider = (
  agentId: string | null | undefined,
): HeterogeneousProviderConfig | undefined => {
  if (!agentId) return undefined;

  const agentState = getAgentStoreState();
  const agent = agentByIdSelectors.getAgentById(agentId)(agentState);
  const userState = useUserStore.getState();

  return resolveCallerHeterogeneousProvider({
    agencyConfig: agentByIdSelectors.getAgencyConfigById(agentId)(agentState),
    agent,
    canManage: getRuntimeCanManageAgent({
      agentId,
      agentUserId: agent?.userId,
      currentUserId: userProfileSelectors.userId(userState),
    }),
    memberOverride: workspaceUserSettingsSelectors.agentModelOverrideById(agentId)(userState),
  });
};
