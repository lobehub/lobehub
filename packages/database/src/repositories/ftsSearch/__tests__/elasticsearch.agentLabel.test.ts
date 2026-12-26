// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agents, messages, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ElasticsearchFtsSearchBackend, type ElasticsearchFtsSearchClient } from '../elasticsearch';
import type { FtsSearchBackendRequest } from '../types';

const db: LobeChatDatabase = await getTestDB();

const userId = 'es-agent-label-user';

const createClient = (ids: string[]): ElasticsearchFtsSearchClient => ({
  search: vi.fn().mockResolvedValue({
    hits: { hits: ids.map((id, index) => ({ _id: id, _score: 10 - index })) },
  }),
});

const request = (entity: 'messages' | 'topics'): FtsSearchBackendRequest => ({
  entity,
  filters: {},
  pagination: { limit: 5 },
  query: { text: 'heirloom' },
  scope: { userId },
});

describe('ElasticsearchFtsSearchBackend agent labels', () => {
  beforeEach(async () => {
    await db.delete(users);
    await db.insert(users).values({ id: userId });
    await db.insert(agents).values({ id: 'es-named-agent', name: 'Recipe Coach', userId });
    await db.insert(topics).values({
      agentId: 'es-named-agent',
      id: 'es-named-topic',
      title: 'Heirloom roundup',
      userId,
    });
    await db.insert(messages).values({
      agentId: 'es-named-agent',
      content: 'Heirloom basil',
      id: 'es-named-msg',
      role: 'user',
      userId,
    });
  });

  it('hydrates topic results with the agent name', async () => {
    const backend = new ElasticsearchFtsSearchBackend(db, {
      client: createClient(['es-named-topic']),
      indexNamespace: 'lobehub-dev',
    });

    const response = await backend.search(request('topics'));

    expect(response.items).toEqual([
      expect.objectContaining({ agent: expect.objectContaining({ name: 'Recipe Coach' }) }),
    ]);
  });

  it('labels message results with the agent name when the title is empty', async () => {
    const backend = new ElasticsearchFtsSearchBackend(db, {
      client: createClient(['es-named-msg']),
      indexNamespace: 'lobehub-dev',
    });

    const response = await backend.search(request('messages'));

    expect(response.items).toEqual([expect.objectContaining({ description: 'Recipe Coach' })]);
  });
});
