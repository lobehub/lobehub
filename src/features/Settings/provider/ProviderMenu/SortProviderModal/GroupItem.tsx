import { Avatar, Flexbox, SortableList } from '@lobehub/ui';
import { memo } from 'react';

import { ProviderIcon } from '@/components/LobeIcons';
import { ICON_SIZE } from '@/const/iconSize';
import { type AiProviderListItem } from '@/types/aiProvider';

interface GroupItemProps extends AiProviderListItem {
  disabled?: boolean;
}

const GroupItem = memo<GroupItemProps>(({ id, name, source, logo, disabled }) => {
  return (
    <>
      <Flexbox horizontal gap={8}>
        {source === 'custom' && logo ? (
          <Avatar
            alt={name || id}
            avatar={logo}
            shape={'square'}
            size={24}
            style={{ borderRadius: 6 }}
          />
        ) : (
          <ProviderIcon
            provider={id}
            size={ICON_SIZE.xxl}
            style={{ borderRadius: 6 }}
            type={'avatar'}
          />
        )}
        {name}
      </Flexbox>
      {!disabled && <SortableList.DragHandle />}
    </>
  );
});

export default GroupItem;
