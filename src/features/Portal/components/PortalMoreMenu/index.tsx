'use client';

import {
  ActionIcon,
  type ActionIconOutdent,
  copyToClipboard,
  DropdownMenu,
  toast,
} from '@lobehub/ui';
import { MoreHorizontal } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { isMobileSurface } from '@/utils/mobileSurface';

import { buildPortalMoreMenuItems } from './buildItems';
import { type PortalMoreMenuConfig } from './types';

interface PortalMoreMenuProps {
  config?: PortalMoreMenuConfig;
  outdent?: ActionIconOutdent;
}

/**
 * The one `…` every portal header shows right after its title. Portals never
 * render it themselves — they declare capabilities on `PortalImpl.useMoreMenu`
 * and the shared header mounts this menu in its title slot.
 */
const PortalMoreMenu = memo<PortalMoreMenuProps>(({ config, outdent }) => {
  const { t } = useTranslation(['portal', 'common']);

  const items = useMemo(
    () =>
      buildPortalMoreMenuItems(config, {
        copy: async (value, successKey, onCopied) => {
          await copyToClipboard(value);
          if (await onCopied?.()) return;
          toast.success(t(successKey));
        },
        mobile: isMobileSurface(),
        t: (key) => (key === 'copy' ? t('copy', { ns: 'common' }) : t(key)),
      }),
    [config, t],
  );

  if (items.length === 0) return null;

  return (
    <DropdownMenu
      iconSpaceMode={'group'}
      items={items}
      placement={'bottomLeft'}
      popupProps={{ style: { minWidth: 180 } }}
    >
      <ActionIcon
        aria-label={t('moreMenu.trigger')}
        icon={MoreHorizontal}
        outdent={outdent}
        size={'small'}
        style={{ flex: 'none' }}
        title={t('moreMenu.trigger')}
      />
    </DropdownMenu>
  );
});

PortalMoreMenu.displayName = 'PortalMoreMenu';

export default PortalMoreMenu;
