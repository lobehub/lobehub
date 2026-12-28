// @vitest-environment node
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agents,
  agentsToSessions,
  chatGroups,
  messages,
  sessions,
  threads,
  topics,
  trashItems,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';

import { DeletedResourceSchema } from '../types/common.type';
import { TopicListSchema, TopicSchema, TopicThreadListSchema } from '../types/topic.type';

const db = await getTestDB();

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => db }));
vi.mock('@/database/models/rbac', () => ({
  RbacModel: class {
    hasAnyPermission = async () => true;
    // The list's view filter reads the caller's workspace grants; none is needed
    // to refuse another member's private agent.
    getUserPermissions = async () => [];
  },
}));
vi.mock('../middleware/auth', () => ({
  requireAuth: async (_c: any, next: any) => next(),
}));
const loop = vi.hoisted(() => ({ deployment: undefined as object | undefined }));
vi.mock('@/server/modules/AgentLoop/configuration', async (original) => ({
  ...(await original<object>()),
  readLoopDeployment: () => loop.deployment,
}));

const { default: TopicRoutes } = await import('./topics.route');
const { default: TrashRoutes } = await import('./trash.route');

const USER = 'topic-route-user';
const TOPIC = 'tpc_topic_route';

const request = (
  path: string,
  init: { body?: unknown; method?: string; workspaceId?: string } = {},
) => {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('userId' as never, USER as never);
    if (init.workspaceId) c.set('workspaceId' as never, init.workspaceId as never);
    await next();
  });
  app.route('/trash', TrashRoutes);
  app.route('/', TopicRoutes);

  return app.request(path, {
    ...(init.body === undefined
      ? {}
      : { body: JSON.stringify(init.body), headers: { 'content-type': 'application/json' } }),
    method: init.method ?? 'GET',
  });
};

const json = async (res: Response) => ((await res.json()) as { data: any }).data;

beforeEach(async () => {
  await db.delete(trashItems);
  await db.delete(users);
  await db.insert(users).values({ email: 'topic@example.com', id: USER });
  await db.insert(topics).values({
    id: TOPIC,
    metadata: { model: 'gpt-x' },
    status: 'active',
    title: 'Route topic',
    totalCost: 0.25,
    userId: USER,
  });
  await db
    .insert(messages)
    .values({ content: 'hi', id: 'msg_topic_route', role: 'user', topicId: TOPIC, userId: USER });
  await db
    .insert(threads)
    .values({ id: 'thd_topic_route', topicId: TOPIC, type: 'standalone', userId: USER });
});

describe('topic routes answer their documented payloads', () => {
  it('GET / and GET /:id carry the message count and the owner', async () => {
    const list = await json(await request('/'));
    expect(() => TopicListSchema.parse(list)).not.toThrow();
    expect(list.total).toBe(1);

    const res = await request(`/${TOPIC}`);
    expect(res.status).toBe(200);
    const topic = await json(res);
    expect(() => TopicSchema.parse(topic)).not.toThrow();
    expect(topic).toMatchObject({ messageCount: 1, totalCost: 0.25, user: { id: USER } });
  });

  it('POST / and PATCH /:id answer the whole topic', async () => {
    const created = await json(await request('/', { body: { title: 'New' }, method: 'POST' }));
    expect(() => TopicSchema.parse(created)).not.toThrow();

    const updated = await json(
      await request(`/${created.id}`, { body: { title: 'Renamed' }, method: 'PATCH' }),
    );
    expect(TopicSchema.parse(updated).title).toBe('Renamed');
  });

  it('takes the engine from a visible Agent, not caller metadata', async () => {
    const agentId = 'agt_topic_route_go';
    await db
      .insert(agents)
      .values({ id: agentId, userId: USER, chatConfig: { newTopicHarness: 'go-v1' } });
    const engineOfNewTopic = async () => {
      const res = await request('/', { body: { agentId, title: 'Go' }, method: 'POST' });
      const created = await json(res);
      expect(created?.id).toBeTruthy();
      const [row] = await db
        .select({ metadata: topics.metadata })
        .from(topics)
        .where(eq(topics.id, created.id));
      return row.metadata?.harness;
    };
    expect(await engineOfNewTopic()).toBeUndefined();
    loop.deployment = {};
    expect(await engineOfNewTopic().finally(() => (loop.deployment = undefined))).toBe('go-v1');
  });

  it('PATCH /:id replaces the metadata a caller may set, and keeps the engine and the live turn', async () => {
    const kept = {
      harness: 'go-v1' as const,
      harnessUpgrade: { at: '2026-01-01T00:00:00.000Z', by: USER, source: 'user' as const },
      runningOperation: { assistantMessageId: 'msg_live', operationId: 'op_live' },
    };
    await db
      .update(topics)
      .set({ metadata: { ...kept, boundDeviceId: 'old-device' } })
      .where(eq(topics.id, TOPIC));

    await request(`/${TOPIC}`, {
      body: { metadata: { workingDirectory: '/repo' } },
      method: 'PATCH',
    });

    const [row] = await db.select().from(topics).where(eq(topics.id, TOPIC));
    expect(row.metadata).toEqual({ ...kept, workingDirectory: '/repo' });
  });

  it('GET /:topicId/threads', async () => {
    const page = await json(await request(`/${TOPIC}/threads`));
    expect(() => TopicThreadListSchema.parse(page)).not.toThrow();
    expect(page.total).toBe(1);
  });

  it('DELETE /:id answers the deleted id, then 404s', async () => {
    const res = await request(`/${TOPIC}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(DeletedResourceSchema.parse(await json(res))).toEqual({ deleted: true, id: TOPIC });

    expect((await request(`/${TOPIC}`, { method: 'DELETE' })).status).toBe(404);
    expect((await request(`/${TOPIC}`)).status).toBe(404);
  });

  it('DELETE /:id moves the topic to the trash, from where it restores', async () => {
    expect((await request(`/${TOPIC}`, { method: 'DELETE' })).status).toBe(200);

    const bin = await json(await request('/trash'));
    const item = bin.items.find((entry: any) => entry.resourceId === TOPIC);
    expect(item).toMatchObject({ resourceType: 'topic', title: 'Route topic' });

    const restored = await request('/trash/restore', { body: { ids: [item.id] }, method: 'POST' });
    expect(restored.status).toBe(200);
    expect((await json(restored)).restored.map((entry: any) => entry.resourceId)).toEqual([TOPIC]);
    const topic = await json(await request(`/${TOPIC}`));
    expect(topic).toMatchObject({ id: TOPIC, title: 'Route topic' });
  });
});

describe('GET / filtered by agent', () => {
  const AGENT = 'agt_topic_route';
  const OTHER_AGENT = 'agt_topic_route_other';
  const SESSION = 'ssn_topic_route';

  const topic = (id: string, values: Partial<typeof topics.$inferInsert> = {}) => ({
    id,
    title: id,
    userId: USER,
    ...values,
  });
  const listOf = async (agentId: string) => {
    const list = await json(await request(`/?agentId=${agentId}`));
    return { ids: list.topics.map(({ id }: { id: string }) => id).sort(), total: list.total };
  };

  beforeEach(async () => {
    await db.insert(agents).values([
      { id: AGENT, userId: USER },
      { id: OTHER_AGENT, userId: USER },
    ]);
  });

  // Regression: the filter went through `agents_to_sessions` alone, so an agent
  // without a legacy session always answered an empty list.
  it('finds the topics of an agent that has no legacy session', async () => {
    await db
      .insert(topics)
      .values([
        topic('tpc_own_1', { agentId: AGENT }),
        topic('tpc_own_2', { agentId: AGENT }),
        topic('tpc_other', { agentId: OTHER_AGENT }),
      ]);

    expect(await listOf(AGENT)).toEqual({ ids: ['tpc_own_1', 'tpc_own_2'], total: 2 });
  });

  it('also finds legacy topics that carry only the session of the agent', async () => {
    await db.insert(sessions).values({ id: SESSION, userId: USER });
    await db.insert(agentsToSessions).values({ agentId: AGENT, sessionId: SESSION, userId: USER });
    await db.insert(topics).values([
      topic('tpc_legacy', { sessionId: SESSION }),
      topic('tpc_own', { agentId: AGENT }),
      // Stamped with its own agent: the shared session must not pull it in.
      topic('tpc_other', { agentId: OTHER_AGENT, sessionId: SESSION }),
    ]);

    expect(await listOf(AGENT)).toEqual({ ids: ['tpc_legacy', 'tpc_own'], total: 2 });
  });

  it('leaves out share visitor and Channel run topics, as the app list does', async () => {
    await db
      .insert(topics)
      .values([
        topic('tpc_own', { agentId: AGENT, trigger: 'chat' }),
        topic('tpc_visitor', { agentId: AGENT, senderId: 'visitor' }),
        topic('tpc_channel', { agentId: AGENT, trigger: 'channel' }),
      ]);

    expect(await listOf(AGENT)).toEqual({ ids: ['tpc_own'], total: 1 });
  });

  it('answers an empty list for an agent the caller does not have', async () => {
    expect(await listOf('agt_topic_route_missing')).toEqual({ ids: [], total: 0 });
  });
});

describe('GET / without an agent filter', () => {
  const GROUP = 'cg_topic_route';

  const listOf = async (query = '') => {
    const list = await json(await request(`/${query}`));
    return { ids: list.topics.map(({ id }: { id: string }) => id).sort(), total: list.total };
  };

  beforeEach(async () => {
    await db.insert(chatGroups).values({ id: GROUP, userId: USER });
    // `TOPIC`, from the outer setup, has no trigger.
    await db.insert(topics).values([
      { id: 'tpc_chat', trigger: 'chat', userId: USER },
      { id: 'tpc_cron', trigger: 'cron', userId: USER },
      { id: 'tpc_visitor', senderId: 'visitor', userId: USER },
      { id: 'tpc_visitor_chat', senderId: 'visitor', trigger: 'chat', userId: USER },
      { id: 'tpc_channel', trigger: 'channel', userId: USER },
      { groupId: GROUP, id: 'tpc_group', userId: USER },
      { groupId: GROUP, id: 'tpc_group_visitor', senderId: 'visitor', userId: USER },
      { groupId: GROUP, id: 'tpc_group_channel', trigger: 'channel', userId: USER },
    ]);
  });

  // Regression: only the agent filter left these out.
  it('leaves out share visitor and Channel run topics, as the app lists do', async () => {
    expect(await listOf()).toEqual({
      ids: ['tpc_chat', 'tpc_cron', 'tpc_group', TOPIC].sort(),
      total: 4,
    });
    expect(await listOf(`?groupId=${GROUP}`)).toEqual({ ids: ['tpc_group'], total: 1 });
    expect(await listOf('?isInbox=true')).toEqual({
      ids: ['tpc_chat', 'tpc_cron', TOPIC].sort(),
      total: 3,
    });
  });

  // Regression: `NOT IN` is never true for NULL, so topics without a trigger went too.
  it('keeps topics without a trigger under excludeTriggers', async () => {
    expect(await listOf('?excludeTriggers=cron&excludeTriggers=eval')).toEqual({
      ids: ['tpc_chat', 'tpc_group', TOPIC].sort(),
      total: 3,
    });
  });

  // Regression: a lone value reaches the schema as a string and answered 400.
  it('takes a single trigger, repeated triggers or a comma-separated list', async () => {
    const withoutCron = { ids: ['tpc_chat', 'tpc_group', TOPIC].sort(), total: 3 };
    expect(await listOf('?excludeTriggers=cron')).toEqual(withoutCron);
    expect(await listOf('?excludeTriggers=cron,eval')).toEqual(withoutCron);

    const chatAndCron = { ids: ['tpc_chat', 'tpc_cron'], total: 2 };
    expect(await listOf('?includeTriggers=chat')).toEqual({ ids: ['tpc_chat'], total: 1 });
    expect(await listOf('?includeTriggers=chat,cron')).toEqual(chatAndCron);
    expect(await listOf('?includeTriggers=chat&includeTriggers=cron')).toEqual(chatAndCron);
  });

  it('answers only the named triggers under includeTriggers, never a Channel run', async () => {
    expect(await listOf('?includeTriggers=chat&includeTriggers=channel')).toEqual({
      ids: ['tpc_chat'],
      total: 1,
    });
  });
});

describe('workspace topics the caller may not view', () => {
  const OTHER = 'topic-route-other';
  const WS = 'ws_topic_route';
  const HIDDEN = 'tpc_topic_route_hidden';
  const SHARED = 'tpc_topic_route_shared';

  beforeEach(async () => {
    await db.insert(users).values({ id: OTHER });
    await db.insert(workspaces).values({ id: WS, name: 'WS', primaryOwnerId: OTHER, slug: 'ws' });
    await db.insert(workspaceMembers).values([
      { role: 'owner', userId: OTHER, workspaceId: WS },
      { role: 'member', userId: USER, workspaceId: WS },
    ]);
    // Another member's private agent: the workspace ownership WHERE still
    // matches its topics, so only the view guard keeps them out.
    await db.insert(agents).values({
      id: 'agt_topic_route_private',
      userId: OTHER,
      visibility: 'private',
      workspaceId: WS,
    });
    await db.insert(topics).values([
      {
        agentId: 'agt_topic_route_private',
        historySummary: 'secret plans',
        id: HIDDEN,
        title: 'Hidden',
        userId: OTHER,
        workspaceId: WS,
      },
      {
        id: SHARED,
        metadata: {
          boundDeviceId: 'device-shared',
          openedBy: {
            agentId: 'agt_topic_route_private',
            at: '2026-12-01T00:00:00Z',
            topicId: HIDDEN,
          },
        },
        title: 'Shared',
        userId: OTHER,
        workspaceId: WS,
      },
    ]);
  });

  it('POST / creates a topic whatever Agent it names', async () => {
    const res = await request('/', {
      body: { agentId: 'agt_topic_route_private', title: 'Named agent' },
      method: 'POST',
      workspaceId: WS,
    });
    expect(res.status).toBe(200);
    const [row] = await db.select().from(topics).where(eq(topics.title, 'Named agent'));
    expect(row).toMatchObject({ agentId: 'agt_topic_route_private', metadata: null, userId: USER });
  });

  it('GET /:id refuses a topic of an agent the caller cannot view', async () => {
    const res = await request(`/${HIDDEN}`, { workspaceId: WS });
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain('secret plans');

    expect((await request(`/${SHARED}`, { workspaceId: WS })).status).toBe(200);
  });

  it('GET / leaves out the topics the caller cannot view', async () => {
    const list = await json(await request('/', { workspaceId: WS }));

    expect(list.topics.map((topic: { id: string }) => topic.id)).toEqual([SHARED]);
  });

  it('never names an agent the caller cannot view in the metadata of a topic they can', async () => {
    const metadata = {
      boundDeviceId: 'device-shared',
      openedBy: { at: '2026-12-01T00:00:00Z', topicId: HIDDEN },
    };

    const list = await json(await request('/', { workspaceId: WS }));
    expect(list.topics[0].metadata).toEqual(metadata);
    const topic = await json(await request(`/${SHARED}`, { workspaceId: WS }));
    expect(topic.metadata).toEqual(metadata);
  });

  it('GET /?agentId does not count the topics of an agent the caller cannot view', async () => {
    const list = await json(
      await request('/?agentId=agt_topic_route_private', { workspaceId: WS }),
    );

    expect(list).toMatchObject({ topics: [], total: 0 });
  });
});
