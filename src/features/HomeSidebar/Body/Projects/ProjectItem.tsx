'use client';

import { ActionIcon, DropdownMenu } from '@lobehub/ui';
import { MoreHorizontalIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import NavItem from '@/features/NavPanel/components/NavItem';
import { useProjectMenuItems } from '@/features/Projects/List/useProjectMenuItems';
import { projectIcon } from '@/features/Projects/ProjectAvatar';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import type { ProjectListItem } from '@/store/project/store';

interface ProjectItemProps {
  active: boolean;
  project: ProjectListItem;
}

/** One project row in the sidebar, with the same favorite / rename / delete menu as the list page. */
const ProjectItem = memo<ProjectItemProps>(({ active, project }) => {
  const { t } = useTranslation('common');
  const { deleting, menuItems } = useProjectMenuItems(project);

  return (
    <WorkspaceLink to={`/project/${project.slug ?? project.id}`}>
      <NavItem
        active={active}
        contextMenuItems={menuItems}
        icon={projectIcon(project)}
        loading={deleting}
        title={project.name}
        actions={() => (
          <DropdownMenu items={menuItems}>
            <ActionIcon
              aria-label={t('more')}
              icon={MoreHorizontalIcon}
              size={'small'}
              style={{ flex: 'none' }}
              title={t('more')}
            />
          </DropdownMenu>
        )}
      />
    </WorkspaceLink>
  );
});

ProjectItem.displayName = 'HomeSidebarProjectItem';

export default ProjectItem;
