'use client';

import type { DropdownItem } from '@lobehub/ui';
import { Icon } from '@lobehub/ui';
import type { TFunction } from 'i18next';
import { PencilLine, Trash } from 'lucide-react';

export interface WorkspaceMenuContext {
  onDelete: () => void;
  onRename: () => void;
  t: TFunction<'adminConsole'>;
}

/**
 * The row's menu. Rename is plain; delete is last, behind a divider, and
 * carries `danger` so the destructive choice never looks like its neighbour.
 */
export const buildWorkspaceMenuItems = ({
  onDelete,
  onRename,
  t,
}: WorkspaceMenuContext): DropdownItem[] => [
  {
    icon: <Icon icon={PencilLine} />,
    key: 'rename',
    label: t('workspaces.rename'),
    onClick: onRename,
  },
  { type: 'divider' },
  {
    danger: true,
    icon: <Icon icon={Trash} />,
    key: 'delete',
    label: t('workspaces.delete'),
    onClick: onDelete,
  },
];
