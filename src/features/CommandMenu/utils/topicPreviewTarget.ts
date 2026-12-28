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
 * Builds the trimmed cmdk item value shared between local generation-topic
 * rows in SearchResults and the preview/selection reconciliation map.
 */
export const getLocalGenerationTopicItemValue = (
  kind: 'image' | 'video',
  item: { id: string; title: string },
): string => `local-${kind}-topic ${item.id} ${item.title}`.trim();

export interface CommandSelectionState {
  previewTarget: TopicPreviewTarget | undefined;
  value: string;
}

const isSamePreviewTarget = (
  a: TopicPreviewTarget | undefined,
  b: TopicPreviewTarget | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.topicId === b.topicId &&
    a.aroundMessageId === b.aroundMessageId &&
    a.highlightQuery === b.highlightQuery &&
    a.title === b.title
  );
};

const hasPreviewKey = (
  map: ReadonlyMap<string, TopicPreviewTarget | undefined>,
  value: string,
): boolean => {
  const trimmed = value.trim();
  if (map.has(trimmed)) return true;

  const lower = trimmed.toLowerCase();
  for (const key of map.keys()) {
    if (key.trim().toLowerCase() === lower) return true;
  }

  return false;
};

/**
 * Keeps the controlled cmdk selection pointing at an existing preview item so
 * keyboard arrows continue firing `onValueChange` even before any mouse hover.
 */
export const resolvePreviewSelectionValue = (
  currentValue: string,
  map: ReadonlyMap<string, TopicPreviewTarget | undefined>,
  firstKey: string | undefined,
): string => {
  if (hasPreviewKey(map, currentValue)) return currentValue;
  return firstKey ?? currentValue;
};

/**
 * Looks up a preview target by cmdk item value, falling back to a trimmed
 * case-insensitive scan if an exact key match misses.
 */
export const lookupPreviewTarget = (
  map: ReadonlyMap<string, TopicPreviewTarget | undefined> | null,
  value: string,
): TopicPreviewTarget | undefined => {
  if (!map) return undefined;
  const trimmed = value.trim();
  if (map.has(trimmed)) return map.get(trimmed);

  const lower = trimmed.toLowerCase();
  for (const [key, target] of map.entries()) {
    if (key.trim().toLowerCase() === lower) return target;
  }

  return undefined;
};

/**
 * Reconciles the controlled cmdk selection value and preview target atomically
 * against the latest previewable result map so Enter and the preview pane
 * always refer to the same topic.
 */
export const reconcilePreviewSelection = (
  current: CommandSelectionState,
  map: ReadonlyMap<string, TopicPreviewTarget | undefined>,
  firstKey: string | undefined,
  firstTarget: TopicPreviewTarget | undefined,
): CommandSelectionState => {
  const nextValue = resolvePreviewSelectionValue(current.value, map, firstKey);
  const rawTarget = hasPreviewKey(map, nextValue)
    ? lookupPreviewTarget(map, nextValue)
    : firstTarget;
  const nextTarget = isSamePreviewTarget(current.previewTarget, rawTarget)
    ? current.previewTarget
    : rawTarget;

  if (nextValue === current.value && nextTarget === current.previewTarget) {
    return current;
  }

  return { previewTarget: nextTarget, value: nextValue };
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

/**
 * Prefers the first highlighted `<mark>` inside the matched message so a long
 * message scrolls the actual hit term into view instead of its card top.
 */
export const resolveMatchedPreviewFocusElement = (container: ParentNode): HTMLElement | null => {
  const matched = container.querySelector<HTMLElement>('[data-preview-matched="true"]');
  if (!matched) return null;
  return matched.querySelector<HTMLElement>('mark') ?? matched;
};
