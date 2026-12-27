import { AccordionRoot } from '@lobehub/ui';
import { memo, useMemo } from 'react';

import { ChannelSection } from '@/business/client/channel/ChannelList';
import { type TopicListScopeAgent } from '@/features/AgentSidebar/Topic/TopicListScope';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import type { ProjectDetail } from '@/store/project';

import { ProjectDirectoryTopics } from '../WorkingDirectories/SidebarTopics';
import SidebarAgents from './SidebarAgents';

export enum ProjectSidebarKey {
  Agents = 'agents',
  Channels = 'channels',
  Topics = 'topics',
}

const DEFAULT_EXPANDED: Record<string, boolean> = {
  [ProjectSidebarKey.Agents]: true,
  [ProjectSidebarKey.Channels]: true,
  [ProjectSidebarKey.Topics]: true,
};

interface SidebarSectionsProps {
  coordinatorAgent?: TopicListScopeAgent;
  coordinatorAgentId: string;
  /** Absent until the project loads. */
  detail?: ProjectDetail;
  projectId: string;
  /** Off for a project that talks in its default channel: it starts no topics. */
  showTopics: boolean;
}

/** The project's agents, then its Channels, then its topics, each collapsible and remembered per project. */
const SidebarSections = memo<SidebarSectionsProps>(
  ({ coordinatorAgent, coordinatorAgentId, detail, projectId, showTopics }) => {
    const sections = useGlobalStore(systemStatusSelectors.projectSidebarSections(projectId));
    const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);

    const expandedKeys = useMemo(() => {
      const resolved = { ...DEFAULT_EXPANDED, ...sections };
      return Object.keys(resolved).filter((key) => resolved[key]);
    }, [sections]);

    return (
      <AccordionRoot
        indicatorPlacement="inline"
        style={{ gap: 8, paddingBlock: 12 }}
        value={expandedKeys}
        onValueChange={(next) => {
          const keys = next as string[];
          updateSystemStatus({
            expandProjectSidebarSectionsByProject: {
              [projectId]: Object.fromEntries(
                Object.values(ProjectSidebarKey).map((key) => [key, keys.includes(key)]),
              ),
            },
          });
        }}
      >
        <SidebarAgents detail={detail} itemKey={ProjectSidebarKey.Agents} />
        <ChannelSection itemKey={ProjectSidebarKey.Channels} projectId={projectId} />
        {showTopics && (
          <ProjectDirectoryTopics
            coordinatorAgent={coordinatorAgent}
            coordinatorAgentId={coordinatorAgentId}
            itemKey={ProjectSidebarKey.Topics}
            projectId={projectId}
          />
        )}
      </AccordionRoot>
    );
  },
);

SidebarSections.displayName = 'ProjectSidebarSections';

export default SidebarSections;
