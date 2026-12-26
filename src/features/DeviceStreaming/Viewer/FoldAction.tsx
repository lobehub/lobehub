import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ActionIcon } from '@lobehub/ui';
import { FoldHorizontalIcon, UnfoldHorizontalIcon } from 'lucide-react';
import { memo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import type { HingeControl } from './client/hingeControl';

const FoldAction = memo<{ hinge: HingeControl }>(({ hinge }) => {
  const { t } = useTranslation('device');
  const open = useSyncExternalStore(hinge.subscribe, hinge.isOpen);
  const label = t(open ? 'streaming.fold.close' : 'streaming.fold.open');

  return (
    <ActionIcon
      aria-label={label}
      icon={open ? FoldHorizontalIcon : UnfoldHorizontalIcon}
      size={{ blockSize: 28, size: ICON_SIZE.md }}
      title={label}
      tooltipProps={{ placement: 'bottom' }}
      onClick={() => hinge.toggle()}
    />
  );
});

FoldAction.displayName = 'StreamFoldAction';

export default FoldAction;
