import { Icon } from '@lobehub/ui';
import { type DropdownItem } from '@lobehub/ui';
import { Copy, FileText, Hash, Link2, Maximize2, Pencil, RotateCw, Trash2 } from 'lucide-react';
import { createElement } from 'react';

import { type PortalMoreMenuConfig } from './types';

export type PortalMoreMenuCopySuccessKey =
  'moreMenu.copyIdSuccess' | 'moreMenu.copyLinkSuccess' | 'moreMenu.copyPathSuccess';

export type PortalMoreMenuLabelKey =
  | 'copy'
  | 'moreMenu.copyId'
  | 'moreMenu.copyLink'
  | 'moreMenu.copyMenu.id'
  | 'moreMenu.copyMenu.link'
  | 'moreMenu.copyMenu.path'
  | 'moreMenu.copyPath'
  | 'moreMenu.delete'
  | 'moreMenu.openInPage'
  | 'moreMenu.refresh'
  | 'moreMenu.rename'
  | PortalMoreMenuCopySuccessKey;

interface BuildOptions {
  copy: (
    value: string,
    successKey: PortalMoreMenuCopySuccessKey,
    onCopied?: () => boolean | Promise<boolean>,
  ) => void;
  /** Mobile portals keep copy actions flat instead of opening a nested submenu. */
  mobile?: boolean;
  t: (key: PortalMoreMenuLabelKey) => string;
}

/**
 * Maps declared capabilities to menu items in the one fixed order every
 * portal shares:
 *
 *   lead items | rename | copy (submenu when 2+ copy items on desktop) / copy link, copy id, copy path, open in page, refresh | extra items | delete
 *
 * Groups with nothing declared vanish together with their divider.
 */
export const buildPortalMoreMenuItems = (
  config: PortalMoreMenuConfig | undefined,
  { copy, mobile = false, t }: BuildOptions,
): DropdownItem[] => {
  if (!config) return [];

  const edit: DropdownItem[] = [];
  if (config.rename)
    edit.push({
      icon: createElement(Icon, { icon: Pencil }),
      key: 'rename',
      label: t('moreMenu.rename'),
      onClick: config.rename,
    });

  const share: DropdownItem[] = [];
  const { copyId, copyLink, copyPath } = config;
  const copyCount = Number(Boolean(copyLink)) + Number(Boolean(copyId)) + Number(Boolean(copyPath));
  const groupCopy = !mobile && copyCount > 1;

  const copyItems: DropdownItem[] = [];
  if (copyLink)
    copyItems.push({
      icon: createElement(Icon, { icon: Link2 }),
      key: 'copyLink',
      label: groupCopy ? t('moreMenu.copyMenu.link') : t('moreMenu.copyLink'),
      onClick: () => copy(copyLink, 'moreMenu.copyLinkSuccess', config.onLinkCopied),
    });
  if (copyId)
    copyItems.push({
      icon: createElement(Icon, { icon: Hash }),
      key: 'copyId',
      label: groupCopy ? t('moreMenu.copyMenu.id') : t('moreMenu.copyId'),
      onClick: () => copy(copyId, 'moreMenu.copyIdSuccess'),
    });
  if (copyPath)
    copyItems.push({
      icon: createElement(Icon, { icon: FileText }),
      key: 'copyPath',
      label: groupCopy ? t('moreMenu.copyMenu.path') : t('moreMenu.copyPath'),
      onClick: () => copy(copyPath, 'moreMenu.copyPathSuccess'),
    });

  if (groupCopy) {
    share.push({
      children: copyItems,
      icon: createElement(Icon, { icon: Copy }),
      key: 'copy',
      label: t('copy'),
    });
  } else {
    share.push(...copyItems);
  }
  if (config.openInPage)
    share.push({
      icon: createElement(Icon, { icon: Maximize2 }),
      key: 'openInPage',
      label: t('moreMenu.openInPage'),
      onClick: config.openInPage,
    });
  const { refresh } = config;
  if (refresh)
    share.push({
      icon: createElement(Icon, { icon: RotateCw }),
      key: 'refresh',
      label: t('moreMenu.refresh'),
      onClick: () => void refresh(),
    });

  const danger: DropdownItem[] = [];
  if (config.delete)
    danger.push({
      danger: true,
      icon: createElement(Icon, { icon: Trash2 }),
      key: 'delete',
      label: t('moreMenu.delete'),
      onClick: config.delete,
    });

  const groups = [config.leadItems ?? [], edit, share, config.extraItems ?? [], danger].filter(
    (group) => group.length,
  );

  return groups.flatMap((group, index) =>
    index === 0 ? group : [{ key: `divider-${index}`, type: 'divider' } as DropdownItem, ...group],
  );
};
