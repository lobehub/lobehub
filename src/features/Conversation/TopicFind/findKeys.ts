export type TopicFindKeyAction = 'close' | 'next' | 'prev';

/** What a key pressed in the topic find input does — browser find-bar conventions. */
export const resolveTopicFindKey = (
  key: string,
  shiftKey: boolean,
): TopicFindKeyAction | undefined => {
  if (key === 'Enter') return shiftKey ? 'prev' : 'next';
  if (key === 'ArrowDown') return 'next';
  if (key === 'ArrowUp') return 'prev';
  if (key === 'Escape') return 'close';
  return undefined;
};
