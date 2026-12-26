import type { AgentDocumentAudience } from '@lobechat/types';

import type { AgentDocumentListItem } from '@/services/agentDocument';

export const LOAD_MODES = ['always', 'progressive'] as const;

export type LoadMode = (typeof LOAD_MODES)[number];

export interface DocumentRuleFilter {
  audience?: AgentDocumentAudience;
  keyword: string;
  mode?: LoadMode;
}

/** Whether the document follows load rules. Folders have no text and skills load on their own. */
export const isConfigurable = (
  document: Pick<AgentDocumentListItem, 'category' | 'isFolder' | 'policyLoad'>,
) => !document.isFolder && document.category !== 'skill' && document.policyLoad !== 'disabled';

/**
 * Orders the rows: always-loaded documents first, each group in the list's own order.
 *
 * Rows already on screen keep their place. Saving a rule changes both the load mode and the time
 * the list is sorted by, and a row that jumps away leaves another document under the pointer.
 */
export const orderRules = <T extends Pick<AgentDocumentListItem, 'id' | 'policyLoad'>>(
  documents: T[],
  shownIds: string[],
): T[] => {
  const places = new Map(shownIds.map((id, index) => [id, index]));
  const place = (document: T) =>
    places.get(document.id) ?? (document.policyLoad === 'always' ? -2 : -1);

  return documents.toSorted((a, b) => place(a) - place(b));
};

/** The rows that match the search and the column filters, in the order given. */
export const filterRules = <
  T extends Pick<AgentDocumentListItem, 'audience' | 'filename' | 'policyLoad' | 'title'>,
>(
  documents: T[],
  { audience, keyword, mode }: DocumentRuleFilter,
): T[] => {
  const query = keyword.trim().toLowerCase();

  return documents.filter(
    (document) =>
      (!mode || document.policyLoad === mode) &&
      (!audience || document.audience === audience) &&
      (!query ||
        document.title.toLowerCase().includes(query) ||
        document.filename.toLowerCase().includes(query)),
  );
};
