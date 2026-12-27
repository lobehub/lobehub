import { describe, expect, it } from 'vitest';

import { listSearchHits } from './searchHits';

const doc = (documentId: string, title: string, fileId?: string) => ({
  documentId,
  fileId,
  knowledgeBaseId: 'kb',
  relevance: 0.8,
  snippet: '',
  title,
  updatedAt: '',
});

describe('listSearchHits', () => {
  it('lists documents found by the full-text search next to the files, each once', () => {
    const file = { fileId: 'file_a', fileName: 'a.pdf', relevanceScore: 0.9, topChunks: [] };

    const hits = listSearchHits({
      documents: [doc('docs_a', 'a', 'file_a'), doc('docs_own', 'Refund policy')],
      fileResults: [file],
    });

    expect(hits).toEqual([
      file,
      { fileId: 'docs_own', fileName: 'Refund policy', relevanceScore: 0.8, topChunks: [] },
    ]);
  });

  it('has nothing to list before the search settled', () => {
    expect(listSearchHits(undefined)).toEqual([]);
  });
});
