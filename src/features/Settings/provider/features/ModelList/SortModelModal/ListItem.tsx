import { Flexbox, SortableList } from '@lobehub/ui';
import { type AiProviderModelListItem } from 'model-bank';
import { memo } from 'react';

import { ModelIcon } from '@/components/LobeIcons';
import { ICON_SIZE } from '@/const/iconSize';

interface ListItemProps extends AiProviderModelListItem {
  disabled?: boolean;
}

const ListItem = memo<ListItemProps>(({ id, displayName, disabled }) => {
  return (
    <>
      <Flexbox horizontal gap={8}>
        <ModelIcon model={id} size={ICON_SIZE.xxl} type={'avatar'} />
        {displayName || id}
      </Flexbox>
      {!disabled && <SortableList.DragHandle />}
    </>
  );
});

export default ListItem;
