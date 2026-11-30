import { Avatar, Flexbox, SortableList } from '@lobehub/ui';
import { memo } from 'react';

import { ProviderIcon } from '@/components/LobeIcons';
import { type AiProviderListItem } from '@/types/aiProvider';

interface GroupItemProps extends AiProviderListItem {
  disabled?: boolean;
}

const GroupItem = memo<GroupItemProps>(({ id, name, logo, disabled }) => {
  return (
    <>
      <Flexbox horizontal gap={8}>
        {/* `logo` wins regardless of source: builtin vendors without a mark in
            `@lobehub/icons` ship their own image, and the drag-order list must
            show the same icon as the menu and the provider card. */}
        {logo ? (
          <Avatar
            alt={name || id}
            avatar={logo}
            shape={'square'}
            size={24}
            style={{ borderRadius: 6 }}
          />
        ) : (
          <ProviderIcon provider={id} size={24} style={{ borderRadius: 6 }} type={'avatar'} />
        )}
        {name}
      </Flexbox>
      {!disabled && <SortableList.DragHandle />}
    </>
  );
});

export default GroupItem;
