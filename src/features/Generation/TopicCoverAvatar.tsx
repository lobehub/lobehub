'use client';

import { Avatar } from '@lobehub/ui';
import type { ComponentProps } from 'react';

import {
  refreshExpiredTopicCover,
  type TopicCoverNamespace,
  type TopicCoverState,
} from './refreshExpiredTopicCover';

type Props = ComponentProps<typeof Avatar> & {
  getTopicState: () => TopicCoverState;
  namespace: TopicCoverNamespace;
  topicId?: string;
};

export function TopicCoverAvatar({
  avatar,
  getTopicState,
  namespace,
  onErrorCapture,
  topicId,
  ...props
}: Props) {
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
          void refreshExpiredTopicCover(namespace, getTopicState, topicId, avatar).catch((error) =>
            console.warn('Failed to refresh expired generation topic covers', error),
          );
        }
      }}
    />
  );
}
