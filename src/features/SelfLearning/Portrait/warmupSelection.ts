import type {
  HistoryTopicItem,
  HistoryTopicsCursor,
  HistoryTopicsPage,
  IngestHistoryOptions,
} from '@/services/expertise';

/** Above this count, the card defaults to a bounded trial run instead of ingesting everything at once. */
export const LARGE_HISTORY_THRESHOLD = 50;
export const DEFAULT_TRIAL_COUNT = 20;
export const WARMUP_PRESET_COUNTS = [10, 20, 50] as const;
export const MAX_MANUAL_WARMUP_TOPICS = 200;

export type WarmupSelectionMode =
  { limit: number; type: 'recent' } | { type: 'all' } | { type: 'manual' };

export const shouldUseTrialPrimaryAction = (candidateCount?: number) =>
  (candidateCount ?? 0) > LARGE_HISTORY_THRESHOLD;

export const getInitialWarmupMode = (candidateCount?: number): WarmupSelectionMode => {
  if (candidateCount !== undefined && candidateCount <= LARGE_HISTORY_THRESHOLD) {
    return { type: 'all' };
  }
  return { limit: DEFAULT_TRIAL_COUNT, type: 'recent' };
};

export const getVisiblePresetCounts = (candidateCount?: number): number[] => {
  if (candidateCount === undefined) return [...WARMUP_PRESET_COUNTS];
  return WARMUP_PRESET_COUNTS.filter((n) => n < candidateCount);
};

export const resolveWarmupRequest = (
  mode: WarmupSelectionMode,
  selectedIds: ReadonlySet<string>,
): IngestHistoryOptions | null => {
  if (mode.type === 'all') return {};
  if (mode.type === 'recent') return { limit: mode.limit };
  if (selectedIds.size === 0) return null;
  return { topicIds: [...selectedIds] };
};

export const toggleSelectedTopicId = (
  current: ReadonlySet<string>,
  topicId: string,
  max = MAX_MANUAL_WARMUP_TOPICS,
): { capped: boolean; next: Set<string> } => {
  const next = new Set(current);
  if (next.has(topicId)) {
    next.delete(topicId);
    return { capped: false, next };
  }
  if (next.size >= max) {
    return { capped: true, next };
  }
  next.add(topicId);
  return { capped: false, next };
};

export interface HistoryTopicExtraPages {
  items: HistoryTopicItem[];
  nextCursor?: HistoryTopicsCursor;
  query: string;
}

export const mergeHistoryTopicPages = (
  firstPage: Partial<HistoryTopicsPage> | undefined,
  extraPages: HistoryTopicExtraPages | null,
  query: string,
): { items: HistoryTopicItem[]; nextCursor?: HistoryTopicsCursor } => {
  const firstItems = firstPage?.items ?? [];
  if (!firstPage) return { items: [], nextCursor: undefined };

  const hasExtraForQuery = extraPages !== null && extraPages.query === query;
  return {
    items: hasExtraForQuery ? [...firstItems, ...extraPages.items] : firstItems,
    nextCursor: hasExtraForQuery ? extraPages.nextCursor : firstPage.nextCursor,
  };
};
