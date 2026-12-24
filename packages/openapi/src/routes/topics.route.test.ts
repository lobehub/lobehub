// @vitest-environment node
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agents,
  messages,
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
    const res = await request('/', { body: { agentId, title: 'Go' }, method: 'POST' });
    const created = await json(res);
    expect(created?.id).toBeTruthy();
    const [row] = await db
      .select({ metadata: topics.metadata })
      .from(topics)
      .where(eq(topics.id, created.id));
    expect(row.metadata?.harness).toBe('go-v1');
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
      { id: SHARED, title: 'Shared', userId: OTHER, workspaceId: WS },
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
});
