'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Building2Icon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useWorkspaces } from '@/business/client/hooks/useWorkspaces';
import NavItem from '@/features/NavPanel/components/NavItem';
import SectionTitle from '@/features/NavPanel/components/SectionTitle';
import { workspaceDevicesPath } from '@/features/Workspace/workspaceDirectoryPath';

const styles = stylex.create({
  empty: {
    paddingBlockStart: '4px',
    paddingBlockEnd: '8px',
    paddingInline: 8,
    lineHeight: 1.5,
  },
});

/**
 * "My workspaces" directory in the personal settings sidebar.
 *
 * Self-hosted builds have no cloud workspace switcher, so a member who was
 * added to a workspace had no way to enter it. This is the minimal entry point:
 * one row per membership, landing on the workspace's device page — where the
 * devices an administrator shared to that workspace are listed. The empty state
 * explains why there is nothing to enter instead of rendering a blank block.
 */
const WorkspaceDirectory = memo(() => {
  const { t } = useTranslation('setting');
  const workspaces = useWorkspaces();

  return (
    <Flexbox gap={4} paddingBlock={4}>
      <SectionTitle>{t('workspaceDirectory.title')}</SectionTitle>
      {workspaces.length === 0 ? (
        <Text {...stylex.props(styles.empty)} color={cssVar.colorTextTertiary} fontSize={12}>
          {t('workspaceDirectory.empty')}
        </Text>
      ) : (
        <Flexbox gap={1}>
          {workspaces.map((workspace) => (
            <Link key={workspace.id} to={workspaceDevicesPath(workspace.slug)}>
              <NavItem icon={Building2Icon} title={workspace.name} />
            </Link>
          ))}
        </Flexbox>
      )}
    </Flexbox>
  );
});

WorkspaceDirectory.displayName = 'WorkspaceDirectory';

export default WorkspaceDirectory;
