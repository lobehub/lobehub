import type { TopicPreviewTarget } from '../types';
import type { MergedTopicSearchResult } from './mergeTopicSearchResults';

/**
 * Builds the trimmed cmdk item value shared between SearchResults rendering
 * and the preview target lookup map.
 */
export const getMergedTopicItemValue = (
  item: Pick<MergedTopicSearchResult, 'id' | 'title'>,
): string => `search-result topic ${item.id} ${item.title}`.trim();

/**
 * Keeps the currently previewed topic selected across result refreshes when the
 * same `(topicId, aroundMessageId)` entry is still present (updating only when
 * `highlightQuery` or `title` changed); otherwise falls back to `firstTarget`.
 */
export const reconcilePreviewTarget = (
  current: TopicPreviewTarget | undefined,
  map: Map<string, TopicPreviewTarget>,
  firstTarget: TopicPreviewTarget | undefined,
): TopicPreviewTarget | undefined => {
  if (!current) return firstTarget;

  for (const target of map.values()) {
    if (target.topicId === current.topicId && target.aroundMessageId === current.aroundMessageId) {
      return target.highlightQuery === current.highlightQuery && target.title === current.title
        ? current
        : target;
    }
  }

  return firstTarget;
};

/**
 * Keeps the controlled cmdk selection pointing at an existing preview item so
 * keyboard arrows continue firing `onValueChange` even before any mouse hover.
 */
export const resolvePreviewSelectionValue = (
  currentValue: string,
  map: ReadonlyMap<string, TopicPreviewTarget>,
  firstKey: string | undefined,
): string => {
  if (map.has(currentValue.trim())) return currentValue;
  return firstKey ?? currentValue;
};

/**
 * Looks up a preview target by cmdk item value, falling back to a trimmed
 * case-insensitive scan if an exact key match misses.
 */
export const lookupPreviewTarget = (
  map: ReadonlyMap<string, TopicPreviewTarget> | null,
  value: string,
): TopicPreviewTarget | undefined => {
  if (!map) return undefined;
  const trimmed = value.trim();
  const exact = map.get(trimmed);
  if (exact) return exact;

  const lower = trimmed.toLowerCase();
  for (const [key, target] of map.entries()) {
    if (key.trim().toLowerCase() === lower) return target;
  }

  return undefined;
};

/**
 * Computes the inner scrollTop inside the preview body without calling
 * `scrollIntoView`, which can scroll overflow-hidden ancestors and clip headers.
 */
export const computeMatchedPreviewScrollTop = ({
  containerClientHeight,
  containerScrollTop,
  containerTop,
  matchedHeight,
  matchedTop,
}: {
  containerClientHeight: number;
  containerScrollTop: number;
  containerTop: number;
  matchedHeight: number;
  matchedTop: number;
}): number => {
  const offset =
    matchedHeight >= containerClientHeight ? 8 : (containerClientHeight - matchedHeight) / 2;
  return Math.max(0, containerScrollTop + (matchedTop - containerTop) - offset);
};
