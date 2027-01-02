// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '../../../type';
import { ElasticsearchFtsSearchBackend, type ElasticsearchFtsSearchClient } from '../elasticsearch';

const db = {} as LobeChatDatabase;
const indexNamespace = 'result-window-test';
const userId = 'result-window-user';

describe('Elasticsearch candidate paging', () => {
  it('pages a bounded pool that is larger than the result window', async () => {
    const ids = Array.from({ length: 16_000 }, (_, i) => `activity-${String(i).padStart(5, '0')}`);
    const search = vi.fn(async ({ body }: { body: Record<string, unknown> }) => {
      const size = body.size as number;
      if (size > 10_000) throw new Error('Result window is too large');
      const after = (body.search_after as [number, string] | undefined)?.[1];
      const start = after ? ids.indexOf(after) + 1 : 0;
      return {
        hits: {
          hits: ids.slice(start, start + size).map((id) => ({ _id: id, _score: 1, sort: [1, id] })),
          total: { value: ids.length },
        },
      };
    });
    const backend = new ElasticsearchFtsSearchBackend(db, {
      client: { search } as unknown as ElasticsearchFtsSearchClient,
      indexNamespace,
    });
    const candidates = (limit: number) =>
      backend.search({
        entity: 'memoryActivities',
        filters: {},
        mode: 'candidates',
        pagination: { limit },
        query: { fields: ['narrative'], text: 'scheduler' },
        scope: { userId },
      });

    const response = await candidates(3840);

    expect(response.candidates.map(({ id }) => id)).toEqual(ids.slice(0, 15_360));
    expect(response.total).toBe(16_000);
    expect(search.mock.calls.map(([{ body }]) => body.size)).toEqual([10_000, 5360]);

    // A pool that fits stays a single request.
    search.mockClear();
    expect((await candidates(20)).candidates).toHaveLength(80);
    expect(search).toHaveBeenCalledTimes(1);
  });
});
