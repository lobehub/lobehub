'use client';

import { Avatar } from '@lobehub/ui';
import type { ComponentProps } from 'react';

import { useGenerationTopicContext } from '../StoreContext';
import { refreshExpiredTopicCover } from './refreshExpiredTopicCover';

type Props = ComponentProps<typeof Avatar> & { topicId?: string };

export function TopicCoverAvatar({ avatar, onErrorCapture, topicId, ...props }: Props) {
  const { namespace, useStore } = useGenerationTopicContext();
  if (!topicId || typeof avatar !== 'string' || !avatar) {
    return <Avatar {...props} avatar={avatar} onErrorCapture={onErrorCapture} />;
  }

  // Avatar keeps its fallback after an image error, so remount it for the new URL.
  return (
    <Avatar
      key={avatar}
      {...props}
      avatar={avatar}
      onErrorCapture={(event) => {
        onErrorCapture?.(event);
        const image = event.target;
        if (image instanceof HTMLImageElement && image.getAttribute('src') === avatar) {
          void refreshExpiredTopicCover(namespace, useStore.getState, topicId, avatar).catch(
            (error) => console.warn('Failed to refresh expired generation topic covers', error),
          );
        }
      }}
    />
  );
}
