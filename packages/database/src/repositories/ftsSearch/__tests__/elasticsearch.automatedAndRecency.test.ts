// @vitest-environment node
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messages, topics, users, workspaces } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ElasticsearchFtsSearchBackend, type ElasticsearchFtsSearchClient } from '../elasticsearch';
import type {
  FtsSearchBackendFilters,
  FtsSearchBackendRequest,
  FtsSearchBackendScope,
} from '../types';

const db: LobeChatDatabase = await getTestDB();

const userId = 'es-auto-recency-user';
const otherUserId = 'es-auto-recency-other-user';
const workspaceId = 'es-auto-recency-workspace';
const indexNamespace = 'lobehub-dev';

const request = (
  entity: FtsSearchBackendRequest['entity'],
  options: {
    filters?: Partial<FtsSearchBackendFilters>;
    limit?: number;
    query?: string;
    scope?: Partial<FtsSearchBackendScope>;
  } = {},
): FtsSearchBackendRequest => ({
  entity,
  filters: { ...options.filters },
  pagination: { limit: options.limit ?? 5 },
  query: { text: options.query ?? 'search phrase' },
  scope: { userId, workspaceId, ...options.scope },
});

const createClient = (
  hits: Array<{ _id: string; _score: number | null }>,
): ElasticsearchFtsSearchClient => ({
  search: vi.fn().mockResolvedValue({ hits: { hits } }),
});

const itemIds = (items: Array<{ id?: string }>) => items.map(({ id }) => id);

beforeEach(async () => {
  await db.delete(users);
  await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await db.insert(workspaces).values({
    id: workspaceId,
    name: 'Search Workspace',
    primaryOwnerId: userId,
    slug: workspaceId,
  });
});

afterEach(async () => {
  await db.delete(users);
});

describe('ElasticsearchFtsSearchBackend recency sorting and automated prompt filtering', () => {
  it('sorts product conversation searches by recency while keeping candidate mode on score', async () => {
    const client = createClient([]);
    const backend = new ElasticsearchFtsSearchBackend(db, { client, indexNamespace });

    await backend.search(request('messages', { limit: 3 }));
    expect(client.search).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          sort: [{ created_at: 'desc' }, { id: 'asc' }],
          track_scores: true,
        }),
        entity: 'messages',
      }),
    );

    await backend.search(request('topics', { limit: 3 }));
    expect(client.search).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          sort: [{ updated_at: 'desc' }, { id: 'asc' }],
          track_scores: true,
        }),
        entity: 'topics',
      }),
    );

    await backend.search({
      entity: 'messages',
      filters: {},
      mode: 'candidates',
      pagination: { limit: 3 },
      query: { fields: ['content'], text: 'search phrase' },
      scope: { userId, workspaceId },
    });
    expect(client.search).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          sort: [{ _score: 'desc' }, { id: 'asc' }],
        }),
        entity: 'messages',
      }),
    );
    const candidateBody = vi.mocked(client.search).mock.calls.at(-1)?.[0].body;
    expect(candidateBody).not.toHaveProperty('track_scores');
  });

  it('excludes hidden system topics and automated user prompts and pages past them', async () => {
    await db.insert(topics).values([
      { id: 'auto-chat', title: 'Regular chat topic', trigger: 'chat', userId, workspaceId },
      { id: 'auto-doc', title: 'Doc chat topic', trigger: 'document', userId, workspaceId },
      { id: 'auto-task', title: 'Task run topic', trigger: 'task', userId, workspaceId },
      {
        id: 'auto-verify',
        title: 'Triggered verify topic',
        trigger: 'verify',
        userId,
        workspaceId,
      },
      {
        id: 'auto-verify-legacy',
        metadata: sql`jsonb_build_object('taskId', 'task_legacy')`,
        title: 'Legacy verify topic',
        userId,
        workspaceId,
      },
      { id: 'auto-cron', title: 'Cron topic', trigger: 'cron', userId, workspaceId },
      { id: 'auto-eval', title: 'Eval topic', trigger: 'eval', userId, workspaceId },
      {
        id: 'auto-goal',
        title: 'Goal supervision topic',
        trigger: 'goal_supervision',
        userId,
        workspaceId,
      },
      {
        id: 'auto-task-mgr',
        title: 'Task manager topic',
        trigger: 'task_manager',
        userId,
        workspaceId,
      },
      {
        id: 'auto-signal',
        title: 'Background signal topic',
        trigger: 'agent_signal',
        userId,
        workspaceId,
      },
      {
        id: 'auto-onboarding',
        title: 'Onboarding topic',
        trigger: 'onboarding',
        userId,
        workspaceId,
      },
    ]);

    const topicClient = createClient([
      { _id: 'auto-signal', _score: 10 },
      { _id: 'auto-onboarding', _score: 9 },
      { _id: 'auto-chat', _score: 8 },
      { _id: 'auto-task', _score: 7 },
    ]);
    const topicBackend = new ElasticsearchFtsSearchBackend(db, {
      client: topicClient,
      indexNamespace,
    });
    const topicRes = await topicBackend.search(request('topics', { limit: 5 }));
    expect(itemIds(topicRes.items as Array<{ id?: string }>).sort()).toEqual([
      'auto-chat',
      'auto-task',
    ]);

    await db.insert(messages).values([
      {
        content: 'task prompt',
        id: 'm-task-user',
        role: 'user',
        topicId: 'auto-task',
        userId,
        workspaceId,
      },
      {
        content: 'verify prompt',
        id: 'm-verify-user',
        role: 'user',
        topicId: 'auto-verify',
        userId,
        workspaceId,
      },
      {
        content: 'legacy verify prompt',
        id: 'm-verify-legacy-user',
        role: 'user',
        topicId: 'auto-verify-legacy',
        userId,
        workspaceId,
      },
      {
        content: 'cron prompt',
        id: 'm-cron-user',
        role: 'user',
        topicId: 'auto-cron',
        userId,
        workspaceId,
      },
      {
        content: 'eval prompt',
        id: 'm-eval-user',
        role: 'user',
        topicId: 'auto-eval',
        userId,
        workspaceId,
      },
      {
        content: 'goal prompt',
        id: 'm-goal-user',
        role: 'user',
        topicId: 'auto-goal',
        userId,
        workspaceId,
      },
      {
        content: 'task manager prompt',
        id: 'm-task-mgr-user',
        role: 'user',
        topicId: 'auto-task-mgr',
        userId,
        workspaceId,
      },
      {
        content: 'signal prompt',
        id: 'm-signal-user',
        role: 'user',
        topicId: 'auto-signal',
        userId,
        workspaceId,
      },
      {
        content: 'signal reply',
        id: 'm-signal-assistant',
        role: 'assistant',
        topicId: 'auto-signal',
        userId,
        workspaceId,
      },
      {
        content: 'onboarding prompt',
        id: 'm-onboarding-user',
        role: 'user',
        topicId: 'auto-onboarding',
        userId,
        workspaceId,
      },
      {
        content: 'onboarding reply',
        id: 'm-onboarding-assistant',
        role: 'assistant',
        topicId: 'auto-onboarding',
        userId,
        workspaceId,
      },
      {
        content: 'task reply',
        createdAt: new Date('2026-08-22T00:00:00.000Z'),
        id: 'm-task-assistant',
        role: 'assistant',
        topicId: 'auto-task',
        userId,
        workspaceId,
      },
      {
        content: 'chat prompt',
        createdAt: new Date('2026-08-23T00:00:00.000Z'),
        id: 'm-chat-user',
        role: 'user',
        topicId: 'auto-chat',
        userId,
        workspaceId,
      },
      {
        content: 'doc prompt',
        createdAt: new Date('2026-08-24T00:00:00.000Z'),
        id: 'm-doc-user',
        role: 'user',
        topicId: 'auto-doc',
        userId,
        workspaceId,
      },
      {
        content: 'topicless prompt',
        createdAt: new Date('2026-08-25T00:00:00.000Z'),
        id: 'm-topicless-user',
        role: 'user',
        userId,
        workspaceId,
      },
    ]);

    const firstPage = [
      'm-task-user',
      'm-verify-user',
      'm-verify-legacy-user',
      'm-cron-user',
      'm-eval-user',
      'm-goal-user',
      'm-task-mgr-user',
      'm-signal-user',
      'm-signal-assistant',
      'm-onboarding-user',
      'm-onboarding-assistant',
      'm-task-assistant',
    ].map((id, index) => ({ _id: id, _score: 10, sort: [100 - index, id] }));

    const msgClient: ElasticsearchFtsSearchClient = {
      search: vi
        .fn()
        .mockResolvedValueOnce({ hits: { hits: firstPage } })
        .mockResolvedValueOnce({
          hits: {
            hits: [
              { _id: 'm-chat-user', _score: 9 },
              { _id: 'm-doc-user', _score: 8 },
              { _id: 'm-topicless-user', _score: 7 },
            ],
          },
        }),
    };
    const msgBackend = new ElasticsearchFtsSearchBackend(db, {
      client: msgClient,
      indexNamespace,
    });
    const msgRes = await msgBackend.search(request('messages', { limit: 3 }));

    expect(itemIds(msgRes.items as Array<{ id?: string }>)).toEqual([
      'm-topicless-user',
      'm-doc-user',
      'm-chat-user',
    ]);
    expect(msgClient.search).toHaveBeenCalledTimes(2);
    expect(msgClient.search).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        body: expect.objectContaining({ search_after: firstPage.at(-1)?.sort }),
      }),
    );

    const widerClient = createClient(
      [
        'm-task-user',
        'm-verify-user',
        'm-verify-legacy-user',
        'm-cron-user',
        'm-eval-user',
        'm-goal-user',
        'm-task-mgr-user',
        'm-signal-user',
        'm-signal-assistant',
        'm-onboarding-user',
        'm-onboarding-assistant',
        'm-task-assistant',
        'm-chat-user',
        'm-doc-user',
        'm-topicless-user',
      ].map((id) => ({ _id: id, _score: 10 })),
    );
    const widerBackend = new ElasticsearchFtsSearchBackend(db, {
      client: widerClient,
      indexNamespace,
    });
    const widerRes = await widerBackend.search(request('messages', { limit: 10 }));
    expect(itemIds(widerRes.items as Array<{ id?: string }>)).toEqual([
      'm-topicless-user',
      'm-doc-user',
      'm-chat-user',
      'm-task-assistant',
    ]);
    expect(
      (widerRes.items as Array<{ id?: string; topicTitle?: string | null }>).find(
        (item) => item.id === 'm-chat-user',
      )?.topicTitle,
    ).toBe('Regular chat topic');
    expect(
      (widerRes.items as Array<{ id?: string; topicTitle?: string | null }>).find(
        (item) => item.id === 'm-topicless-user',
      )?.topicTitle,
    ).toBeNull();
  });

  it('sorts product conversation searches by relevance when requested', async () => {
    await db.insert(topics).values([
      { id: 'rel-topic-a', title: 'Topic Alpha', trigger: 'chat', userId, workspaceId },
      { id: 'rel-topic-b', title: 'Topic Beta', trigger: 'chat', userId, workspaceId },
    ]);
    await db.insert(messages).values([
      {
        content: 'older strong match',
        createdAt: new Date('2026-08-01T00:00:00.000Z'),
        id: 'rel-msg-old',
        role: 'user',
        topicId: 'rel-topic-a',
        userId,
        workspaceId,
      },
      {
        content: 'newer weak match',
        createdAt: new Date('2026-08-25T00:00:00.000Z'),
        id: 'rel-msg-new',
        role: 'user',
        topicId: 'rel-topic-b',
        userId,
        workspaceId,
      },
    ]);

    const client = createClient([
      { _id: 'rel-msg-old', _score: 12 },
      { _id: 'rel-msg-new', _score: 4 },
    ]);
    const backend = new ElasticsearchFtsSearchBackend(db, { client, indexNamespace });
    const res = await backend.search(
      request('messages', { filters: { sort: 'relevance' }, limit: 5 }),
    );

    expect(client.search).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          sort: [{ _score: 'desc' }, { id: 'asc' }],
        }),
      }),
    );
    expect(itemIds(res.items as Array<{ id?: string }>)).toEqual(['rel-msg-old', 'rel-msg-new']);
    expect(
      (res.items as Array<{ topicTitle?: string | null }>).map((item) => item.topicTitle),
    ).toEqual(['Topic Alpha', 'Topic Beta']);
  });
});
