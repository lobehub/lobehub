import { INBOX_SESSION_ID, isHeterogeneousAgentModelId } from '@lobechat/const';
import type { SidebarAgentItem } from '@lobechat/types';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useHomeStore } from '@/store/home';
import { homeAgentListSelectors } from '@/store/home/selectors';
import { useProjectStore } from '@/store/project';
import { useUserStore } from '@/store/user';
import { authSelectors, userProfileSelectors } from '@/store/user/selectors';

import { projectAgentIds, projectMemberAgentIds } from './projectAgentOrder';

export interface ChannelAgentOption extends SidebarAgentItem {
  /** External runtime label source; `undefined` for a Native Agent. */
  runtime?: string;
}

/** Same rule as `ChannelService.resolveAgent`: anything but Native needs a device. */
const agentRuntime = (agent: SidebarAgentItem) =>
  agent.heterogeneousType ||
  (isHeterogeneousAgentModelId(agent.model) ? agent.model : undefined) ||
  undefined;

/**
 * The project's own Agents: ranked for the picker, all of its members, and whether the caller may
 * add another one. The project sidebar has usually loaded the detail under its route slug
 * already, so reuse it by id before fetching.
 */
const useProjectAgents = (projectId?: string) => {
  const detail = useProjectStore((s) =>
    projectId
      ? Object.values(s.projectDetailMap).find((item) => item?.project.id === projectId)
      : undefined,
  );
  useProjectStore((s) => s.useFetchProjectDetail)(projectId && !detail ? projectId : undefined);
  return {
    canAddToProject: detail?.permissions?.canManageMembers ?? false,
    memberIds: projectMemberAgentIds(detail),
    priorityIds: projectAgentIds(detail),
    projectName: detail?.project.name,
  };
};

/**
 * The Agents among `agents` the caller owns, the only ones a plain member may add to a group.
 * Everything in the personal space is the caller's own; a workspace lists colleagues' public
 * Agents too, so it keeps those the caller created.
 */
export const ownAgentOptions = <T extends Pick<SidebarAgentItem, 'userId'>>(
  agents: T[],
  { inWorkspace, userId }: { inWorkspace: boolean; userId?: string },
) => (inWorkspace ? agents.filter((agent) => !!userId && agent.userId === userId) : agents);

/**
 * Every Agent the user can add, from the full sidebar list rather than the recent
 * delegation targets, so older Agents stay reachable. Lobe AI cannot join a Channel, nor can a
 * private Agent in a workspace: a group would show it to every member, so the server refuses it.
 * Inside a project, `projectAgentIds` names the project's Agents to list first, and `project`
 * says which Agents are already its members: a project Channel seats only those, so picking
 * anyone else adds them to the project too. With `ownOnly`, for a plain member, only the caller's
 * own Agents (see {@link ownAgentOptions}), and none from outside a project.
 */
export const useChannelAgentOptions = (projectId?: string, { ownOnly = false } = {}) => {
  const isLogin = useUserStore(authSelectors.isLogin);
  const userId = useUserStore(userProfileSelectors.userId);
  const inWorkspace = !!useActiveWorkspaceId();
  const sync = useHomeStore((s) => s.useFetchAgentList)(isLogin);
  const ready = useHomeStore(homeAgentListSelectors.isAgentListInit);
  const items = useHomeStore(homeAgentListSelectors.allAgents);
  const project = useProjectAgents(projectId);
  const usable = items.filter(
    (item) =>
      item.type === 'agent' &&
      item.slug !== INBOX_SESSION_ID &&
      !(inWorkspace && item.visibility === 'private'),
  );
  const agents: ChannelAgentOption[] | undefined = ready
    ? (ownOnly ? ownAgentOptions(usable, { inWorkspace, userId }) : usable).map((item) => ({
        ...item,
        runtime: agentRuntime(item),
      }))
    : undefined;
  return {
    agents,
    error: sync.error,
    project: projectId
      ? {
          // A plain member never seats an Agent in the project through a Channel.
          canAddAgents: !ownOnly && project.canAddToProject,
          memberIds: project.memberIds,
          name: project.projectName,
        }
      : undefined,
    projectAgentIds: project.priorityIds,
    retry: () => void sync.revalidate(),
  };
};
