import type { FileSearchResult } from '@lobechat/types';

import type { SearchKnowledgeBaseState } from './types';

/**
 * What a search found, one entry per file or document: matched files first, then the documents
 * the full-text search found that are not among them. An agent's own library holds documents only,
 * so counting files alone would call every hit in it "No results".
 */
export const listSearchHits = (
  state?: Partial<Pick<SearchKnowledgeBaseState, 'documents' | 'fileResults'>>,
): FileSearchResult[] => {
  const files = state?.fileResults ?? [];
  const fileIds = new Set(files.map(({ fileId }) => fileId));

  return [
    ...files,
    ...(state?.documents ?? [])
      .filter(({ documentId, fileId }) => !fileIds.has(fileId ?? documentId))
      .map(({ documentId, relevance, title }) => ({
        fileId: documentId,
        fileName: title,
        relevanceScore: relevance,
        topChunks: [],
      })),
  ];
};
