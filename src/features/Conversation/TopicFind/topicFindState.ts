export type TopicFindBarStatus =
  | { kind: 'empty' }
  | { kind: 'error' }
  | { kind: 'idle' }
  | { kind: 'matches'; label: string }
  | { kind: 'searching' };

export interface TopicFindBarViewState {
  canStep: boolean;
  status: TopicFindBarStatus;
}

/**
 * Derives whether stepping is safe and what the compact status slot shows.
 * Because `useTopicSearch` keeps previous matches while loading a new keyword,
 * stepping stays disabled until the current input has settled and succeeded.
 */
export const resolveTopicFindBarState = ({
  activeIndex,
  count,
  failed,
  isSearching,
  settledKeyword,
  value,
}: {
  activeIndex: number;
  count: number;
  failed: boolean;
  isSearching: boolean;
  settledKeyword: string;
  value: string;
}): TopicFindBarViewState => {
  const settled = !!settledKeyword && settledKeyword === value.trim();
  if (!settled) return { canStep: false, status: { kind: 'idle' } };
  if (failed) return { canStep: false, status: { kind: 'error' } };
  if (isSearching) return { canStep: false, status: { kind: 'searching' } };
  if (count === 0) return { canStep: false, status: { kind: 'empty' } };

  return {
    canStep: true,
    status: {
      kind: 'matches',
      label: activeIndex >= 0 ? `${activeIndex + 1}/${count}` : `${count}`,
    },
  };
};
