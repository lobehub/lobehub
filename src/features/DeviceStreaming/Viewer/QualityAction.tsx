import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ActionIcon, DropdownMenu, Flexbox, Tooltip } from '@lobehub/ui';
import { SlidersHorizontalIcon } from 'lucide-react';

import { type QualityMenuOptions, useQualityMenu } from './useQualityMenu';

/** Limits on the picture: the resolution captured and the bitrate it may climb to. */
const QualityAction = (props: QualityMenuOptions) => {
  const { active, disabled, items, title } = useQualityMenu(props);

  // The tooltip sits on a wrapper: a disabled button takes no pointer, and its title says why.
  // The menu's trigger overrides the button's own `disabled`, so it has to be told as well.
  return (
    <Tooltip placement={'bottom'} title={title}>
      <Flexbox>
        <DropdownMenu items={items} placement={'bottomRight'} triggerProps={{ disabled }}>
          <ActionIcon
            active={active}
            aria-label={title}
            disabled={disabled}
            icon={SlidersHorizontalIcon}
            size={{ blockSize: 28, size: ICON_SIZE.md }}
          />
        </DropdownMenu>
      </Flexbox>
    </Tooltip>
  );
};

QualityAction.displayName = 'StreamQualityAction';

export default QualityAction;
