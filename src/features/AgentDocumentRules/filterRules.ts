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

/** The rows the page shows: always-loaded documents first, each group in the list's own order. */
export const filterRules = <
  T extends Pick<AgentDocumentListItem, 'audience' | 'filename' | 'policyLoad' | 'title'>,
>(
  documents: T[],
  { audience, keyword, mode }: DocumentRuleFilter,
): T[] => {
  const query = keyword.trim().toLowerCase();

  return documents
    .filter(
      (document) =>
        (!mode || document.policyLoad === mode) &&
        (!audience || document.audience === audience) &&
        (!query ||
          document.title.toLowerCase().includes(query) ||
          document.filename.toLowerCase().includes(query)),
    )
    .sort((a, b) => Number(b.policyLoad === 'always') - Number(a.policyLoad === 'always'));
};
