'use client';

import type { AdminWorkspaceListItem } from '@lobechat/types';
import { ActionIcon, DropdownMenu, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { MoreHorizontal } from 'lucide-react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { styles } from './style';
import { buildWorkspaceMenuItems } from './workspaceMenuItems';

interface WorkspaceRowProps {
  onDelete: (workspace: AdminWorkspaceListItem) => void;
  onOpen: (workspace: AdminWorkspaceListItem) => void;
  onRename: (workspace: AdminWorkspaceListItem) => void;
  workspace: AdminWorkspaceListItem;
}

const WorkspaceRow = memo<WorkspaceRowProps>(({ onDelete, onOpen, onRename, workspace }) => {
  const { t } = useTranslation('adminConsole');

  const menuItems = useCallback(
    () =>
      buildWorkspaceMenuItems({
        onDelete: () => onDelete(workspace),
        onRename: () => onRename(workspace),
        t,
      }),
    [onDelete, onRename, t, workspace],
  );

  const actionsLabel = t('workspaces.actionsFor', { name: workspace.name });

  return (
    <div {...stylex.props(styles.listRow)}>
      {/*
        The row opens the member drawer; the menu is a SIBLING of this button
        rather than a child. Nesting a button inside a `role="button"` row is
        invalid ARIA and makes one click do two things (open the menu AND the
        drawer). The `stopPropagation` on the menu wrapper keeps that true for
        anyone who later re-nests the markup.
      */}
      <div
        {...stylex.props(styles.listRowButton)}
        aria-label={workspace.name}
        role={'button'}
        tabIndex={0}
        onClick={() => onOpen(workspace)}
        onKeyDown={(event) => {
          // Enter and Space are what a button answers to; Space would otherwise
          // scroll the page.
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          onOpen(workspace);
        }}
      >
        <div {...stylex.props(styles.listRowMain)}>
          <Text ellipsis weight={500}>
            {workspace.name}
          </Text>
          <Text ellipsis type={'secondary'}>
            {workspace.slug}
          </Text>
        </div>
        <div {...stylex.props(styles.listRowStats)}>
          <Text type={'secondary'}>
            {t('workspaces.members', { count: workspace.memberCount })}
          </Text>
          <Text type={'secondary'}>
            {t('workspaces.devices', { count: workspace.deviceCount })}
          </Text>
          <Text ellipsis style={{ maxWidth: 200 }} type={'secondary'}>
            {workspace.ownerUsername ?? workspace.ownerEmail}
          </Text>
        </div>
      </div>

      <div
        {...stylex.props(styles.listRowActions)}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <DropdownMenu items={menuItems} placement={'bottomRight'}>
          {/* The trigger has no text, so it needs an accessible name of its own:
              "Actions for <workspace>", not "Actions". */}
          <ActionIcon
            aria-label={actionsLabel}
            icon={MoreHorizontal}
            size={'small'}
            title={actionsLabel}
          />
        </DropdownMenu>
      </div>
    </div>
  );
});

WorkspaceRow.displayName = 'AdminWorkspaceRow';

export default WorkspaceRow;
