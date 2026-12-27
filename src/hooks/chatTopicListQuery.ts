import type { TopicQuerySortBy } from '@lobechat/types';

import { channelsAvailable } from '@/business/client/channel/capability';
import { getActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import {
  MAIN_SIDEBAR_EXCLUDE_TRIGGERS,
  normalizeSidebarTopicSources,
  type SidebarTopicSource,
  sidebarTopicTriggerFilter,
  withoutChannelSource,
} from '@/const/topic';
import { resolveAgentTopicGroupMode } from '@/features/AgentSidebar/Topic/utils/topicGroupMode';
import { useAgentStore } from '@/store/agent';
import { agentSelectors, builtinAgentSelectors } from '@/store/agent/selectors';
import {
  normalizeTopicListParams,
  type TopicListParams,
} from '@/store/chat/slices/topic/projection';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { getServerConfigStoreState, serverConfigSelectors } from '@/store/serverConfig';
import { type ServerConfigStore } from '@/store/serverConfig/store';
import { useUserStore } from '@/store/user';
import { preferenceSelectors } from '@/store/user/selectors';
import type { TopicGroupMode } from '@/types/topic';

const EXCLUDE_STATUSES_COMPLETED = ['completed'];

/**
 * Filter / sort identity of a sidebar list request — the local-first resource's
 * `query`, which decides which persisted row may hydrate the bucket.
 */
export interface SidebarTopicListQuery {
  excludeStatuses?: string[];
  excludeTriggers?: string[];
  includeTriggers?: string[];
  onlyMine?: boolean;
  sortBy?: TopicQuerySortBy;
}

/**
 * Whether Channels are known to be off, so the sidebar must not list Channel runs. Unknown until
 * the user's flags load, which counts as on: the first paint then asks for the same list as the
 * loaded page wherever Channels are on, instead of switching lists under the user.
 */
export const isChannelsOff = (s: ServerConfigStore | undefined): boolean =>
  !channelsAvailable || (!!s?.serverConfigInit && !serverConfigSelectors.enableChannels(s));

/**
 * Pure derivation of that identity from its inputs.
 *
 * Both readers below feed it — the reactive hook that renders the sidebar and
 * the imperative one the route loader uses before the first paint — so the two
 * paths can never ask for different rows.
 *
 * Topic sources (the sidebar's "Source" filter) only apply to an agent; group
 * sessions keep hiding the system-owned triggers.
 *
 * "Group by status" ordering is resolved server-side so the highest-priority
 * topics stay on the first page even when the list is paginated; only the agent
 * sidebar supports it, group sessions keep the default updatedAt ordering.
 */
export const deriveSidebarTopicListQuery = ({
  channelsOff,
  includeCompleted,
  isGroupSession,
  onlyMine,
  sources,
  topicGroupMode,
}: {
  channelsOff: boolean;
  includeCompleted: boolean;
  isGroupSession: boolean;
  onlyMine: boolean;
  sources: readonly SidebarTopicSource[];
  topicGroupMode: TopicGroupMode;
}): SidebarTopicListQuery => ({
  excludeStatuses: includeCompleted ? undefined : EXCLUDE_STATUSES_COMPLETED,
  ...(isGroupSession
    ? { excludeTriggers: MAIN_SIDEBAR_EXCLUDE_TRIGGERS }
    : sidebarTopicTriggerFilter(channelsOff ? withoutChannelSource(sources) : sources)),
  onlyMine: onlyMine || undefined,
  sortBy: !isGroupSession && topicGroupMode === 'byStatus' ? 'status' : undefined,
});

/**
 * Topic-group mode of one agent, resolved the same way the sidebar resolves it
 * for the active agent (agent config → CLI-agent default → user preference).
 */
export const getTopicGroupModeForAgent = (agentId?: string): TopicGroupMode => {
  const agentState = useAgentStore.getState();
  const config = agentId
    ? agentSelectors.getAgentConfigById(agentId)(agentState)
    : agentSelectors.currentAgentConfig(agentState);

  return resolveAgentTopicGroupMode({
    agentTopicGroupMode: config?.chatConfig?.topicGroupMode,
    agentType: config?.agencyConfig?.heterogeneousProvider?.type,
    globalMode: preferenceSelectors.topicGroupMode(useUserStore.getState()),
  });
};

/** Topic sources one agent's sidebar lists (agent config, else the default). */
export const getTopicSourcesForAgent = (agentId?: string): SidebarTopicSource[] => {
  const agentState = useAgentStore.getState();
  const config = agentId
    ? agentSelectors.getAgentConfigById(agentId)(agentState)
    : agentSelectors.currentAgentConfig(agentState);

  return normalizeSidebarTopicSources(config?.chatConfig?.topicSources);
};

/**
 * The exact params the agent sidebar will ask for, computed without React so a
 * route loader can hydrate the persisted page before the first paint.
 *
 * `session.agentId` names the *route's* agent: until the agent layout commits,
 * the stores still hold the previously active agent.
 */
export const getSidebarTopicListParams = (session: {
  agentId?: string;
  groupId?: string;
}): TopicListParams | null => {
  const { agentId, groupId } = session;
  if (!agentId && !groupId) return null;

  const agentState = useAgentStore.getState();
  const inboxAgentId = builtinAgentSelectors.inboxAgentId(agentState);
  const userState = useUserStore.getState();
  const globalState = useGlobalStore.getState();

  return normalizeTopicListParams({
    ...deriveSidebarTopicListQuery({
      channelsOff: isChannelsOff(getServerConfigStoreState()),
      includeCompleted: preferenceSelectors.topicIncludeCompleted(userState),
      isGroupSession: !!groupId,
      onlyMine:
        !!getActiveWorkspaceId() &&
        systemStatusSelectors.topicOnlyMine(groupId ?? agentId)(globalState),
      sources: getTopicSourcesForAgent(agentId),
      topicGroupMode: getTopicGroupModeForAgent(agentId),
    }),
    agentId,
    groupId,
    isInbox: !groupId && !!inboxAgentId && inboxAgentId === agentId,
    pageSize: systemStatusSelectors.topicPageSize(globalState),
  });
};
