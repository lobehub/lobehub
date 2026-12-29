import type { FtsSearchResult } from '@/database/repositories/ftsSearch';

interface SearchResultFallbackTitles {
  defaultAgent: string;
  untitledTopic: string;
}

/**
 * Resolve the visible row title for a Command Menu search hit.
 * Agents with neither `name` nor role `title` (matched via description/system role)
 * arrive with an empty `title` and fall back to the localized default agent label.
 */
export const getSearchResultDisplayTitle = (
  result: FtsSearchResult,
  fallbacks: SearchResultFallbackTitles,
): string => {
  if (result.type === 'message') {
    return result.topicTitle || fallbacks.untitledTopic;
  }
  if (result.type === 'agent') {
    return result.title || fallbacks.defaultAgent;
  }
  return result.title;
};
