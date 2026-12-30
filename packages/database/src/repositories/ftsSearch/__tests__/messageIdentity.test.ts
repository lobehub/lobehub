// @vitest-environment node
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agents, messages, topics, users, workspaces } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ElasticsearchFtsSearchBackend, type ElasticsearchFtsSearchClient } from '../elasticsearch';
import { FtsSearchRepo } from '../index';
import { buildFtsSearchAgentMeta, resolveFtsMessageAgent } from '../messageIdentity';
import { PgLikeFtsSearchBackend } from '../pgLike';

const db: LobeChatDatabase = await getTestDB();
const isServerDB = process.env.TEST_SERVER_DB === '1';

const userId = 'msg-id-user';
const otherUserId = 'msg-id-other-user';
const workspaceId = 'msg-id-workspace';

const createEsClient = (
  hits: Array<{ _id: string; _score: number | null }>,
): ElasticsearchFtsSearchClient => ({
  search: vi.fn().mockResolvedValue({ hits: { hits } }),
});

describe('ftsSearch message identity helpers', () => {
  it('prefers agent personal name over role title and falls back to General Chat', () => {
    expect(
      buildFtsSearchAgentMeta({
        avatar: '🦊',
        backgroundColor: '#ffe4b5',
        name: 'Sienna',
        slug: null,
        title: 'LobeHub Concierge',
      }),
    ).toEqual({
      avatar: '🦊',
      backgroundColor: '#ffe4b5',
      name: 'Sienna',
      title: 'LobeHub Concierge',
    });

    expect(resolveFtsMessageAgent(null, null)).toEqual({
      agent: null,
      description: 'General Chat',
    });

    expect(
      resolveFtsMessageAgent(null, {
        avatar: '🦊',
        backgroundColor: '#ffe4b5',
        id: 'id-named-agent',
        name: 'Sienna',
        slug: null,
        title: 'LobeHub Concierge',
      }),
    ).toEqual({
      agent: {
        avatar: '🦊',
        backgroundColor: '#ffe4b5',
        id: 'id-named-agent',
        name: 'Sienna',
        title: 'LobeHub Concierge',
      },
      description: 'Sienna',
    });
  });
});

describe('ftsSearch message identity hydration', () => {
  beforeEach(async () => {
    await db.delete(users);
    await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
    await db.insert(workspaces).values({
      id: workspaceId,
      name: 'Identity Workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });
    await db
      .update(users)
      .set({ avatar: null, fullName: 'Bob Teammate', username: 'bob' })
      .where(eq(users.id, otherUserId));
    await db.insert(agents).values([
      {
        avatar: '🦊',
        backgroundColor: '#ffe4b5',
        id: 'id-named-agent',
        name: 'Sienna',
        title: 'LobeHub Concierge',
        userId,
        workspaceId,
      },
      {
        avatar: '🔒',
        id: 'id-foreign-private-agent',
        name: 'Secret Agent',
        title: 'Hidden Role',
        userId: otherUserId,
        visibility: 'private',
        workspaceId,
      },
    ]);
    await db.insert(topics).values({
      agentId: 'id-named-agent',
      id: 'id-named-topic',
      title: 'Nebula Named Topic',
      userId,
      workspaceId,
    });
    await db.insert(messages).values([
      {
        // Leave agentId null so hydration falls back to topics.agentId.
        agentId: null,
        content: 'Nebula question from teammate',
        id: 'id-named-user-msg',
        metadata: {
          botSender: { fullName: 'Channel Guest', id: 'guest-1', platform: 'discord' },
          trigger: 'bot',
          usage: { totalTokens: 500 },
        },
        role: 'user',
        topicId: 'id-named-topic',
        userId: otherUserId,
        workspaceId,
      },
      {
        agentId: 'id-named-agent',
        content: 'Nebula answer from Sienna',
        id: 'id-named-assistant-msg',
        metadata: { trigger: 'bot', usage: { totalTokens: 250 } },
        role: 'assistant',
        topicId: 'id-named-topic',
        userId,
        workspaceId,
      },
      {
        agentId: 'id-foreign-private-agent',
        content: 'Nebula foreign private agent message',
        id: 'id-foreign-agent-msg',
        role: 'assistant',
        topicId: null,
        userId,
        workspaceId,
      },
    ]);
  });

  const assertPostgresHydration = async (repo: FtsSearchRepo) => {
    const results = await repo.search({ query: 'Nebula' });
    const topic = results.find((r) => r.type === 'topic' && r.id === 'id-named-topic');
    expect(topic?.type === 'topic' && topic.agent).toEqual({
      avatar: '🦊',
      backgroundColor: '#ffe4b5',
      name: 'Sienna',
      title: 'LobeHub Concierge',
    });

    const userMsg = results.find((r) => r.type === 'message' && r.id === 'id-named-user-msg');
    expect(userMsg?.type).toBe('message');
    if (userMsg?.type === 'message') {
      expect(userMsg.description).toBe('Sienna');
      expect(userMsg.agent).toEqual({
        avatar: '🦊',
        backgroundColor: '#ffe4b5',
        id: 'id-named-agent',
        name: 'Sienna',
        title: 'LobeHub Concierge',
      });
      expect(userMsg.sender).toEqual({
        avatar: null,
        fullName: 'Bob Teammate',
        id: otherUserId,
        username: 'bob',
      });
      expect(userMsg.metadata).toEqual({
        botSender: { fullName: 'Channel Guest', id: 'guest-1', platform: 'discord' },
        trigger: 'bot',
      });
    }

    const assistantMsg = results.find(
      (r) => r.type === 'message' && r.id === 'id-named-assistant-msg',
    );
    expect(assistantMsg?.type).toBe('message');
    if (assistantMsg?.type === 'message') {
      expect(assistantMsg.description).toBe('Sienna');
      expect(assistantMsg.agent?.id).toBe('id-named-agent');
      expect(assistantMsg.sender).toBeNull();
      expect(assistantMsg.metadata).toBeNull();
    }

    const foreignMsg = results.find((r) => r.type === 'message' && r.id === 'id-foreign-agent-msg');
    expect(foreignMsg?.type).toBe('message');
    if (foreignMsg?.type === 'message') {
      expect(foreignMsg.agent).toBeNull();
      expect(foreignMsg.description).toBe('General Chat');
    }
  };

  it('hydrates identity, fallback topic agent, and foreign sentinel via pg_like', async () => {
    const repo = new FtsSearchRepo(db, userId, workspaceId, undefined, {
      backend: new PgLikeFtsSearchBackend(db, { userId, workspaceId }),
    });
    await assertPostgresHydration(repo);
  });

  it.skipIf(!isServerDB)(
    'hydrates identity, fallback topic agent, and foreign sentinel via pg_search',
    async () => {
      const repo = new FtsSearchRepo(db, userId, workspaceId);
      await assertPostgresHydration(repo);
    },
  );

  it('hydrates identity, fallback topic agent, and compact metadata via Elasticsearch', async () => {
    const indexNamespace = 'lobehub-dev';
    const topicRes = await new ElasticsearchFtsSearchBackend(db, {
      client: createEsClient([{ _id: 'id-named-topic', _score: 10 }]),
      indexNamespace,
    }).search({
      entity: 'topics',
      filters: {},
      pagination: { limit: 5 },
      query: { text: 'Nebula' },
      scope: { userId, workspaceId },
    });

    expect(topicRes.items[0]).toMatchObject({
      agent: {
        avatar: '🦊',
        backgroundColor: '#ffe4b5',
        name: 'Sienna',
        title: 'LobeHub Concierge',
      },
      id: 'id-named-topic',
      type: 'topic',
    });

    const messageRes = await new ElasticsearchFtsSearchBackend(db, {
      client: createEsClient([
        { _id: 'id-named-user-msg', _score: 10 },
        { _id: 'id-named-assistant-msg', _score: 9 },
        { _id: 'id-foreign-agent-msg', _score: 8 },
      ]),
      indexNamespace,
    }).search({
      entity: 'messages',
      filters: {},
      pagination: { limit: 5 },
      query: { text: 'Nebula' },
      scope: { userId, workspaceId },
    });

    const userItem = messageRes.items.find(
      (item) => 'id' in item && item.id === 'id-named-user-msg',
    );
    const assistantItem = messageRes.items.find(
      (item) => 'id' in item && item.id === 'id-named-assistant-msg',
    );
    const foreignItem = messageRes.items.find(
      (item) => 'id' in item && item.id === 'id-foreign-agent-msg',
    );

    expect(userItem).toMatchObject({
      agent: {
        avatar: '🦊',
        backgroundColor: '#ffe4b5',
        id: 'id-named-agent',
        name: 'Sienna',
        title: 'LobeHub Concierge',
      },
      description: 'Sienna',
      metadata: {
        botSender: { fullName: 'Channel Guest', id: 'guest-1', platform: 'discord' },
        trigger: 'bot',
      },
      sender: {
        avatar: null,
        fullName: 'Bob Teammate',
        id: otherUserId,
        username: 'bob',
      },
      type: 'message',
    });
    expect(assistantItem).toMatchObject({
      agent: {
        avatar: '🦊',
        backgroundColor: '#ffe4b5',
        id: 'id-named-agent',
        name: 'Sienna',
        title: 'LobeHub Concierge',
      },
      description: 'Sienna',
      metadata: null,
      sender: null,
      type: 'message',
    });
    // Elasticsearch enforces visibleParent(messages.agentId, agents.id),
    // so a message owned by a foreign private agent is omitted entirely.
    expect(foreignItem).toBeUndefined();
  });
});
