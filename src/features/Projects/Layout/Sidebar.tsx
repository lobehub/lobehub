'use client';

import { Flexbox } from '@lobehub/ui';
import { HouseIcon, LayoutDashboardIcon, ListTodoIcon, SettingsIcon } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';

import { useProjectDefaultChannel } from '@/business/client/channel/useProjectDefaultChannel';
import AsyncError from '@/components/AsyncError';
import { useDashboardFeature } from '@/features/Dashboard/hooks/useDashboardFeature';
import NavItem from '@/features/NavPanel/components/NavItem';
import { NavPanelPortal } from '@/features/NavPanel/NavPanelPortal';
import SideBarLayout from '@/features/NavPanel/SideBarLayout';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useActiveRouteParams } from '@/hooks/useActiveRouteParams';
import { useCurrentProjectDetail, useProjectByRef, useProjectStore } from '@/store/project';

import { projectComposerAgents } from '../Workspace/projectComposerAgents';
import {
  getProjectDashboardPath,
  getProjectGoalsPath,
  getProjectHomePath,
  getProjectTasksPath,
  isProjectSectionActive,
  toProjectPathname,
} from './navigation';
import ProjectHeader from './ProjectHeader';
import SidebarSections from './SidebarSections';

const ProjectSidebarContent = memo(() => {
  const { t } = useTranslation('project');
  const { projectId } = useActiveRouteParams<{ projectId: string }>();
  const navigate = useWorkspaceAwareNavigate();
  const pathname = toProjectPathname(useLocation().pathname);
  const detail = useCurrentProjectDetail(projectId);
  const detailSWR = useProjectStore((s) => s.useFetchProjectDetail)(projectId);
  // The list row is enough for the header and topics; the detail can come later.
  const project = useProjectByRef(projectId);
  const defaultChannel = useProjectDefaultChannel(
    project?.id ?? '',
    project?.coordinatorAgentId ?? '',
  );
  // Without a channel to talk in, the project has a home page and a topic list.
  const startsTopics = !!project && !defaultChannel.loading && !defaultChannel.channelId;
  const { enabled: dashboardEnabled } = useDashboardFeature();
  const projectHomePath = getProjectHomePath(projectId!);
  const projectTasksPath = getProjectTasksPath(projectId!);
  const projectGoalsPath = getProjectGoalsPath(projectId!);
  const projectDashboardPath = getProjectDashboardPath(projectId!);

  // The main agent leads the composer list; its meta names its topic group before any topic.
  const coordinatorAgent = useMemo(
    () => (detail?.project ? projectComposerAgents(detail)[0] : undefined),
    [detail],
  );

  const header = <ProjectHeader project={project} />;

  if (detailSWR.error && !detail)
    return (
      <SideBarLayout
        header={header}
        body={
          <AsyncError error={detailSWR.error} variant="inline" onRetry={detailSWR.revalidate} />
        }
      />
    );

  return (
    <SideBarLayout
      header={header}
      body={
        <Flexbox gap={1} paddingInline={4}>
          {startsTopics && (
            <NavItem
              active={pathname === projectHomePath}
              icon={HouseIcon}
              title={t('sections.home')}
              onClick={() => navigate(projectHomePath)}
            />
          )}
          {/* Goals and scheduled tasks are tabs of the task page, so one entry covers all three. */}
          <NavItem
            active={pathname === projectTasksPath || pathname === projectGoalsPath}
            icon={ListTodoIcon}
            title={t('sections.tasks')}
            onClick={() => navigate(projectTasksPath)}
          />
          {dashboardEnabled && (
            <NavItem
              active={isProjectSectionActive(pathname, projectDashboardPath)}
              icon={LayoutDashboardIcon}
              title={t('sections.dashboard')}
              onClick={() => navigate(projectDashboardPath)}
            />
          )}
          <NavItem
            active={pathname.includes(`/project/${projectId}/settings`)}
            icon={SettingsIcon}
            title={t('topics.settings')}
            onClick={() => navigate(`/project/${projectId}/settings/general`)}
          />
          {project && (
            <SidebarSections
              coordinatorAgent={coordinatorAgent}
              coordinatorAgentId={project.coordinatorAgentId}
              detail={detail}
              projectId={project.id}
              showTopics={startsTopics}
            />
          )}
        </Flexbox>
      }
    />
  );
});

const ProjectSidebar = memo(() => (
  <NavPanelPortal navKey="project">
    <ProjectSidebarContent />
  </NavPanelPortal>
));

ProjectSidebar.displayName = 'ProjectSidebar';

export default ProjectSidebar;
