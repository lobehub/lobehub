// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { searchElasticsearchCandidates } from './candidates';
import type { ElasticsearchFtsSearchClient } from './types';

const runMessageCandidateSearch = async (text: string) => {
  const search = vi.fn().mockResolvedValue({ hits: { hits: [] } });
  const client: ElasticsearchFtsSearchClient = { search };

  await searchElasticsearchCandidates(
    { client, indexNamespace: 'lobehub-dev' },
    {
      entity: 'messages',
      filters: {},
      mode: 'candidates',
      pagination: { limit: 5 },
      query: { fields: ['content'], text },
      scope: { userId: 'user-1' },
    },
    { entity: 'messages' },
    text,
  );

  return search;
};

describe('searchElasticsearchCandidates CJK match clauses', () => {
  it('uses phrase matching without operator for multi-character CJK tokens', async () => {
    const search = await runMessageCandidateSearch('小红书');

    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          query: {
            bool: expect.objectContaining({
              must: [
                {
                  multi_match: {
                    fields: ['content'],
                    query: '小红书',
                    type: 'phrase',
                  },
                },
              ],
            }),
          },
        }),
      }),
    );
  });

  it('splits mixed CJK and Latin or multi-term CJK queries into independent bool.must clauses', async () => {
    const mixedSearch = await runMessageCandidateSearch('小红书 MCP 书');

    expect(mixedSearch).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          query: {
            bool: expect.objectContaining({
              must: [
                {
                  multi_match: {
                    fields: ['content'],
                    query: '小红书',
                    type: 'phrase',
                  },
                },
                {
                  multi_match: {
                    fields: ['content'],
                    operator: 'and',
                    query: 'MCP',
                    type: 'best_fields',
                    zero_terms_query: 'all',
                  },
                },
                {
                  multi_match: {
                    fields: ['content'],
                    operator: 'and',
                    query: '书',
                    type: 'best_fields',
                    zero_terms_query: 'all',
                  },
                },
              ],
            }),
          },
        }),
      }),
    );

    const multiCjkSearch = await runMessageCandidateSearch('小红书 自动化');

    expect(multiCjkSearch).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          query: {
            bool: expect.objectContaining({
              must: [
                {
                  multi_match: {
                    fields: ['content'],
                    query: '小红书',
                    type: 'phrase',
                  },
                },
                {
                  multi_match: {
                    fields: ['content'],
                    query: '自动化',
                    type: 'phrase',
                  },
                },
              ],
            }),
          },
        }),
      }),
    );
  });

  it('keeps zero_terms_query all for non-CJK tokens so English stop words do not drop mixed matches', async () => {
    const search = await runMessageCandidateSearch('中文 and English');

    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          query: {
            bool: expect.objectContaining({
              must: [
                {
                  multi_match: {
                    fields: ['content'],
                    query: '中文',
                    type: 'phrase',
                  },
                },
                {
                  multi_match: {
                    fields: ['content'],
                    operator: 'and',
                    query: 'and',
                    type: 'best_fields',
                    zero_terms_query: 'all',
                  },
                },
                {
                  multi_match: {
                    fields: ['content'],
                    operator: 'and',
                    query: 'English',
                    type: 'best_fields',
                    zero_terms_query: 'all',
                  },
                },
              ],
            }),
          },
        }),
      }),
    );
  });

  it('keeps a single best_fields clause with operator and for Latin or single-CJK-character queries', async () => {
    const latinSearch = await runMessageCandidateSearch('hello world');

    expect(latinSearch).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          query: {
            bool: expect.objectContaining({
              must: [
                {
                  multi_match: {
                    fields: ['content'],
                    operator: 'and',
                    query: 'hello world',
                    type: 'best_fields',
                  },
                },
              ],
            }),
          },
        }),
      }),
    );

    const singleCharSearch = await runMessageCandidateSearch('书');

    expect(singleCharSearch).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          query: {
            bool: expect.objectContaining({
              must: [
                {
                  multi_match: {
                    fields: ['content'],
                    operator: 'and',
                    query: '书',
                    type: 'best_fields',
                  },
                },
              ],
            }),
          },
        }),
      }),
    );
  });
});
