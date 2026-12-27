import type { ChatTopicMetadata } from '@lobechat/types';

/** Merge what a new topic is written with, later parts winning; `undefined` when there is nothing. */
export const mergeTopicMetadata = (
  ...parts: (Partial<ChatTopicMetadata> | undefined)[]
): ChatTopicMetadata | undefined => {
  const present = parts.filter((part) => part && Object.keys(part).length > 0);
  return present.length > 0 ? Object.assign({}, ...present) : undefined;
};
