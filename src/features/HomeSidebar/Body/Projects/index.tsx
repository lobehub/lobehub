'use client';

import {
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  accordionStyles,
  AccordionTrigger,
  ActionIcon,
  ContextMenuTrigger,
  cx,
  DropdownMenu,
  Flexbox,
  Spin,
} from '@lobehub/ui';
import { ArrowRight, MoreHorizontalIcon, PlusIcon } from 'lucide-react';
import { memo, type MouseEvent, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import AsyncError from '@/components/AsyncError';
import { toFavoritePath } from '@/features/Favorites/path';
import SectionTitle, {
  sectionItemClassName,
  useSectionTriggerStyle,
} from '@/features/NavPanel/components/SectionTitle';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { openCreateProjectModal } from '@/features/Projects/CreateProjectModal';
import { sortProjects } from '@/features/Projects/List/sortProjects';
import { resolveProjectListState } from '@/features/Projects/projectListState';
import { useCanManageProject } from '@/features/Projects/useCanManageProject';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useLoadedProjectList, useProjectStore } from '@/store/project';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

import { useSidebarSectionMenuItems } from '../useSidebarSectionMenuItems';
import ProjectItem from './ProjectItem';
import { resolveActiveProjectRef } from './resolveActiveProjectRef';

interface ProjectsProps {
  itemKey: string;
}

/**
 * Projects as a collapsible section, laid out like Agents: the header leads to
 * the full list and creates a project; the panel lists them in the order the
 * projects page uses, so the current one is one click away from anywhere.
 */
const Projects = memo<ProjectsProps>(({ itemKey }) => {
  const { t } = useTranslation(['project', 'common']);
  const sectionTriggerStyle = useSectionTriggerStyle();
  const enabled = useUserStore(labPreferSelectors.enableProjects);
  const projects = useLoadedProjectList();
  const { error, isHydrated, isValidating, revalidate } = useProjectStore(
    (s) => s.useFetchProjectList,
  )(enabled);
  const listState = resolveProjectListState({ error, isHydrated, isValidating, projects });
  const sortBy = useGlobalStore(systemStatusSelectors.projectListSortBy);
  const canManage = useCanManageProject();
  const menuItems = useSidebarSectionMenuItems(itemKey);
  const navigate = useWorkspaceAwareNavigate();

  const { pathname } = useActiveLocation();
  const activeRef = resolveActiveProjectRef(toFavoritePath(pathname, useActiveWorkspaceSlug()));

  const sorted = useMemo(
    () => (projects ? sortProjects(projects, sortBy) : []),
    [projects, sortBy],
  );

  const handleViewAll = useCallback(
    (e: MouseEvent) => {
      // Stop the click from toggling the accordion header.
      e.stopPropagation();
      navigate('/projects');
    },
    [navigate],
  );

  const handleCreate = useCallback((e: MouseEvent) => {
    e.stopPropagation();
    openCreateProjectModal();
  }, []);

  if (!enabled) return null;

  const renderPanel = () => {
    if (listState === 'error')
      return <AsyncError error={error} variant="inline" onRetry={() => revalidate()} />;
    if (listState === 'loading') return <SkeletonList rows={3} />;

    return (
      <Flexbox gap={1} paddingBlock={1}>
        {sorted.map((project) => (
          <ProjectItem
            active={!!activeRef && (activeRef === project.slug || activeRef === project.id)}
            key={project.id}
            project={project}
          />
        ))}
      </Flexbox>
    );
  };

  return (
    <AccordionItem className={sectionItemClassName} value={itemKey}>
      <ContextMenuTrigger items={menuItems}>
        <AccordionHeader>
          <AccordionTrigger style={sectionTriggerStyle}>
            <Flexbox horizontal align="center" gap={4}>
              <SectionTitle>{t('tab.projects', { ns: 'common' })}</SectionTitle>
              {isValidating && isHydrated && <Spin size="small" variant="network" />}
            </Flexbox>
          </AccordionTrigger>
          <Flexbox
            horizontal
            align="center"
            gap={2}
            className={cx(
              'accordion-action',
              accordionStyles.action,
              accordionStyles.actionBorderless,
            )}
          >
            <ActionIcon
              icon={ArrowRight}
              size={'small'}
              title={t('list.viewAll')}
              onClick={handleViewAll}
            />
            <DropdownMenu items={menuItems}>
              <ActionIcon
                aria-label={t('more', { ns: 'common' })}
                icon={MoreHorizontalIcon}
                size={'small'}
                style={{ flex: 'none' }}
                title={t('more', { ns: 'common' })}
              />
            </DropdownMenu>
            {canManage && (
              <ActionIcon
                icon={PlusIcon}
                size={'small'}
                title={t('create.action')}
                onClick={handleCreate}
              />
            )}
          </Flexbox>
        </AccordionHeader>
      </ContextMenuTrigger>
      <AccordionPanel>{renderPanel()}</AccordionPanel>
    </AccordionItem>
  );
});

Projects.displayName = 'HomeSidebarProjects';

export default Projects;
