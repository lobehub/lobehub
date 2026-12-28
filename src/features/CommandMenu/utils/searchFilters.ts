import type { FtsSearchTimeRange } from '@/database/repositories/ftsSearch';

import type { ValidSearchType } from './queryParser';

export type TimeRangePreset = 'all' | 'today' | '7d' | '30d' | '90d';
export type SearchSortMode = 'recent' | 'relevance';

export const PRIMARY_FILTER_TYPES_GLOBAL: readonly (ValidSearchType | undefined)[] = [
  undefined,
  'message',
  'topic',
  'page',
  'file',
  'agent',
  'task',
];

export const PRIMARY_FILTER_TYPES_AGENT: readonly (ValidSearchType | undefined)[] = [
  undefined,
  'topic',
  'task',
  'goal',
];

export const SECONDARY_FILTER_TYPES_GLOBAL: readonly ValidSearchType[] = [
  'chatGroup',
  'goal',
  'folder',
  'knowledgeBase',
  'memory',
  'mcp',
  'plugin',
  'communityAgent',
];

export const TIME_RANGE_PRESETS: readonly TimeRangePreset[] = ['all', 'today', '7d', '30d', '90d'];

export const getPrimaryFilterTypes = (
  isAgentScoped: boolean,
): readonly (ValidSearchType | undefined)[] =>
  isAgentScoped ? PRIMARY_FILTER_TYPES_AGENT : PRIMARY_FILTER_TYPES_GLOBAL;

export const resolveTypeFilterForScope = (
  current: ValidSearchType | undefined,
  isAgentScoped: boolean,
): ValidSearchType | undefined => {
  if (!current || !isAgentScoped) return current;
  if (current === 'message') return 'topic';
  return PRIMARY_FILTER_TYPES_AGENT.includes(current) ? current : undefined;
};

export const cycleTypeFilter = (
  current: ValidSearchType | undefined,
  isAgentScoped: boolean,
  direction: 1 | -1 = 1,
): ValidSearchType | undefined => {
  const options = getPrimaryFilterTypes(isAgentScoped);
  const currentIndex = options.indexOf(current);
  if (currentIndex === -1) return direction === 1 ? options[0] : options.at(-1);
  return options[(currentIndex + direction + options.length) % options.length];
};

const DAY_MS = 24 * 60 * 60 * 1000;

export const resolveTimeRange = (
  preset: TimeRangePreset,
  now: Date = new Date(),
): FtsSearchTimeRange | undefined => {
  if (preset === 'all') return undefined;

  if (preset === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return { field: 'updatedAt', start };
  }

  const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
  return {
    field: 'updatedAt',
    start: new Date(now.getTime() - days * DAY_MS),
  };
};

export interface CommandSearchData<TResult> {
  key: string;
  results: TResult[];
}

export interface CommandSearchView<TResult> {
  hasCurrentResponse: boolean;
  isInitialLoading: boolean;
  isRefreshing: boolean;
  results: TResult[];
  searchError: unknown;
}

/**
 * Selects what CommandMenu renders for the current search request key.
 * Keeps previous results visible while a follow-up request is in flight so
 * typing never flashes an empty state, and drops stale results once the
 * current request errors so old hits never pose as answers to a failed query.
 */
export const selectCommandSearchView = <TResult>({
  data,
  error,
  hasSearch,
  requestKey,
}: {
  data?: CommandSearchData<TResult>;
  error?: unknown;
  hasSearch: boolean;
  requestKey: string;
}): CommandSearchView<TResult> => {
  if (!hasSearch) {
    return {
      hasCurrentResponse: false,
      isInitialLoading: false,
      isRefreshing: false,
      results: [],
      searchError: undefined,
    };
  }

  const isCurrent = data?.key === requestKey;
  if (isCurrent) {
    return {
      hasCurrentResponse: true,
      isInitialLoading: false,
      isRefreshing: false,
      results: data.results,
      searchError: undefined,
    };
  }

  if (error) {
    return {
      hasCurrentResponse: false,
      isInitialLoading: false,
      isRefreshing: false,
      results: [],
      searchError: error,
    };
  }

  const previousResults = data?.results;
  const hasPrevious = previousResults !== undefined && previousResults.length > 0;
  return {
    hasCurrentResponse: false,
    isInitialLoading: !hasPrevious,
    isRefreshing: hasPrevious,
    results: previousResults ?? [],
    searchError: undefined,
  };
};

/**
 * Returns whether the user entered an actual filter term. A bare `>` only
 * switches into command mode and should keep unpinned settings items collapsed.
 */
export const hasActiveCommandQuery = (search: string): boolean => {
  const trimmed = search.trimStart();
  if (trimmed.startsWith('>')) return trimmed.slice(1).trim().length > 0;
  return trimmed.length > 0;
};

/**
 * Scores CommandMenu items in search mode and explicit `>` command mode.
 * Content results keep a constant score above commands so server ordering
 * (recency or relevance) stays intact and built-in commands never bury hits.
 */
export const scoreCommandItem = (
  itemValue: string,
  searchValue: string,
  keywords: string[] | undefined,
  filterFn: (value: string, search: string, keywords?: string[]) => number,
  options: { isCommandPrefix: boolean },
): number => {
  const isSearchResult = itemValue.startsWith('search-result ');

  if (options.isCommandPrefix) {
    if (isSearchResult) return 0;
    const stripped = searchValue.trimStart().replace(/^>\s*/, '');
    if (!stripped) return 1;
    return filterFn(itemValue, stripped, keywords);
  }

  if (isSearchResult) return 0.95;
  const raw = filterFn(itemValue, searchValue, keywords);
  return raw >= 0.7 ? raw * 0.5 : 0;
};
