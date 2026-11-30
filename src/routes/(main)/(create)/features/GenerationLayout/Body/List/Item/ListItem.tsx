'use client';

import { type DropdownItem } from '@lobehub/ui';
import { ActionIcon, cssVar } from '@lobehub/ui';
import { Trash } from 'lucide-react';
import type { CSSProperties, MouseEvent } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { TopicCoverAvatar } from '@/features/Generation/TopicCoverAvatar';
import NavItem from '@/features/NavPanel/components/NavItem';
import { type ImageGenerationTopic } from '@/types/generation';

import { useGenerationTopicContext } from '../StoreContext';

interface TopicItemProps {
  contextMenuItems?: DropdownItem[] | (() => DropdownItem[]);
  isActive?: boolean;
  isLoading?: boolean;
  isUpdating?: boolean;
  onClick?: () => void;
  onDelete?: (e: MouseEvent) => void;
  style?: CSSProperties;
  topic: ImageGenerationTopic;
}

const ListItem = memo<TopicItemProps>(
  ({ topic, style, isLoading, onClick, onDelete, isActive, isUpdating, contextMenuItems }) => {
    const { namespace, useStore } = useGenerationTopicContext();
    const { t } = useTranslation(namespace);

    return (
      <NavItem
        actions={<ActionIcon icon={Trash} size="small" onClick={onDelete} />}
        active={isActive}
        contextMenuItems={contextMenuItems}
        disabled={isUpdating}
        key={topic.id}
        loading={isLoading || isUpdating}
        style={style}
        title={topic.title || t('topic.untitled')}
        icon={
          <TopicCoverAvatar
            avatar={topic.coverUrl ?? ''}
            background={cssVar.colorFillSecondary}
            getTopicState={useStore.getState}
            loading={isLoading}
            namespace={namespace}
            shape="square"
            size={32}
            topicId={topic.coverUrl ? topic.id : undefined}
            style={{
              flex: 'none',
            }}
          />
        }
        onClick={onClick}
      />
    );
  },
);

export default ListItem;
