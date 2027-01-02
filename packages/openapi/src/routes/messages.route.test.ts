// @vitest-environment node
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agents,
  files,
  messages,
  messagesFiles,
  sessions,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';

import { DeletedResourceSchema, DeletedResourcesSchema } from '../types/common.type';
import { MessageCountSchema, MessageListSchema, MessageSchema } from '../types/message.type';

const db = await getTestDB();

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => db }));
vi.mock('@/database/models/rbac', () => ({
  RbacModel: class {
    hasAnyPermission = async () => true;
    // The view filter reads the caller's workspace grants; none is needed to
    // refuse another member's private agent.
    getUserPermissions = async () => [];
  },
}));
vi.mock('../middleware/auth', () => ({
  requireAuth: async (_c: any, next: any) => next(),
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFullFileUrl = async (key: string) => `https://files.example.com/${key}`;
  },
}));

const { default: MessageRoutes } = await import('./messages.route');

const USER = 'message-route-user';
const TOPIC = 'tpc_message_route';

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
  app.route('/', MessageRoutes);

  return app.request(path, {
    ...(init.body === undefined
      ? {}
      : { body: JSON.stringify(init.body), headers: { 'content-type': 'application/json' } }),
    method: init.method ?? 'GET',
  });
};

const json = async (res: Response) => ((await res.json()) as { data: any }).data;

beforeEach(async () => {
  await db.delete(users);
  await db.insert(users).values({ id: USER });
  await db.insert(sessions).values({ id: 'ssn_message_route', slug: 'route', userId: USER });
  await db.insert(topics).values({ id: TOPIC, sessionId: 'ssn_message_route', userId: USER });
  await db.insert(files).values({
    fileType: 'image/png',
    id: 'file_message_route',
    name: 'a.png',
    size: 3,
    url: 'files/a.png',
    userId: USER,
  });
  await db.insert(messages).values([
    {
      content: 'hello',
      id: 'msg_route_1',
      role: 'user',
      sessionId: 'ssn_message_route',
      topicId: TOPIC,
      userId: USER,
    },
    { content: 'hi', id: 'msg_route_2', role: 'assistant', topicId: TOPIC, userId: USER },
  ]);
  await db
    .insert(messagesFiles)
    .values({ fileId: 'file_message_route', messageId: 'msg_route_1', userId: USER });
});

describe('message routes answer their documented payloads', () => {
  it('GET /:id embeds files, session and topic', async () => {
    const res = await request('/msg_route_1');
    expect(res.status).toBe(200);

    const message = await json(res);
    expect(() => MessageSchema.parse(message)).not.toThrow();
    expect(message.files.map((file: { url: string }) => file.url)).toEqual([
      'https://files.example.com/files/a.png',
    ]);
    expect(message.session.id).toBe('ssn_message_route');
    expect(message.topic.id).toBe(TOPIC);
  });

  it('GET / and GET /count', async () => {
    const list = await json(await request(`/?topicId=${TOPIC}`));
    expect(() => MessageListSchema.parse(list)).not.toThrow();
    expect(list.total).toBe(2);

    const count = await json(await request(`/count?topicId=${TOPIC}`));
    expect(MessageCountSchema.parse(count)).toEqual({ count: 2 });
  });

  it('POST / answers the stored message', async () => {
    const res = await request('/', {
      body: { content: 'new', role: 'user', topicId: TOPIC },
      method: 'POST',
    });
    expect(res.status).toBe(200);
    const message = await json(res);
    expect(() => MessageSchema.parse(message)).not.toThrow();
  });

  it('DELETE /:id answers the deleted id', async () => {
    const res = await request('/msg_route_2', { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(DeletedResourceSchema.parse(await json(res))).toEqual({
      deleted: true,
      id: 'msg_route_2',
    });
  });

  it('DELETE /:id answers 404 for a message it did not delete', async () => {
    const res = await request('/msg_missing', { method: 'DELETE' });
    expect(res.status).toBe(404);
  });

  it('DELETE / counts only the messages it actually removed', async () => {
    const res = await request('/', {
      body: { messageIds: ['msg_route_1', 'msg_route_2', 'msg_missing'] },
      method: 'DELETE',
    });
    expect(res.status).toBe(200);
    expect(DeletedResourcesSchema.parse(await json(res))).toEqual({ count: 2, deleted: true });
  });
});

describe('GET / with a keyword', () => {
  const VISITOR_TOPIC = 'tpc_message_route_visitor';

  const search = async (query: string) => {
    const list = await json(await request(`/?keyword=pelican&${query}`));
    return { ids: list.messages.map(({ id }: { id: string }) => id).sort(), total: list.total };
  };

  beforeEach(async () => {
    // A visitor's topic and a Channel run both carry the caller's `userId`.
    await db.insert(topics).values([
      { id: VISITOR_TOPIC, senderId: 'visitor', userId: USER },
      { id: 'tpc_message_route_channel', trigger: 'channel', userId: USER },
    ]);
    const message = (id: string, topicId: string | null) => ({
      content: `pelican ${id}`,
      id,
      role: 'user' as const,
      topicId,
      userId: USER,
    });
    await db
      .insert(messages)
      .values([
        message('msg_search_own', TOPIC),
        message('msg_search_no_topic', null),
        message('msg_search_visitor', VISITOR_TOPIC),
        message('msg_search_channel', 'tpc_message_route_channel'),
      ]);
  });

  // Regression: the search across conversations matched on ownership alone.
  it('leaves out share visitor and Channel run messages, as the app search does', async () => {
    expect(await search(`userId=${USER}`)).toEqual({
      ids: ['msg_search_no_topic', 'msg_search_own'],
      total: 2,
    });
  });

  it('still searches a conversation the caller names', async () => {
    expect(await search(`topicId=${VISITOR_TOPIC}`)).toEqual({
      ids: ['msg_search_visitor'],
      total: 1,
    });
  });
});

describe('workspace messages of a conversation the caller may not view', () => {
  const OTHER = 'message-route-other';
  const WS = 'ws_message_route';
  const PRIVATE_AGENT = 'agt_message_route_private';
  const HIDDEN_TOPIC = 'tpc_message_route_hidden';

  beforeEach(async () => {
    await db.insert(users).values({ id: OTHER });
    await db.insert(workspaces).values({ id: WS, name: 'WS', primaryOwnerId: OTHER, slug: 'ws' });
    await db.insert(workspaceMembers).values([
      { role: 'owner', userId: OTHER, workspaceId: WS },
      { role: 'member', userId: USER, workspaceId: WS },
    ]);
    // Another member's private agent: the workspace ownership WHERE still
    // matches its messages, so only the view guard keeps them out.
    await db
      .insert(agents)
      .values({ id: PRIVATE_AGENT, userId: OTHER, visibility: 'private', workspaceId: WS });
    await db.insert(topics).values([
      { agentId: PRIVATE_AGENT, id: HIDDEN_TOPIC, userId: OTHER, workspaceId: WS },
      { id: 'tpc_message_route_shared', userId: OTHER, workspaceId: WS },
    ]);
    await db.insert(messages).values([
      {
        agentId: PRIVATE_AGENT,
        content: 'secret plans',
        id: 'msg_route_hidden',
        role: 'assistant',
        topicId: HIDDEN_TOPIC,
        userId: OTHER,
        workspaceId: WS,
      },
      {
        content: 'team notes',
        id: 'msg_route_shared',
        role: 'user',
        topicId: 'tpc_message_route_shared',
        userId: OTHER,
        workspaceId: WS,
      },
    ]);
  });

  it('GET /?topicId refuses the whole conversation', async () => {
    const res = await request(`/?topicId=${HIDDEN_TOPIC}`, { workspaceId: WS });

    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain('secret plans');
  });

  it('GET /?userId leaves out the messages the caller cannot view', async () => {
    const list = await json(await request(`/?userId=${USER}`, { workspaceId: WS }));

    expect(list.messages.map((message: { id: string }) => message.id)).toEqual([
      'msg_route_shared',
    ]);
  });

  it('GET /:id reads such a message as absent', async () => {
    const res = await request('/msg_route_hidden', { workspaceId: WS });

    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('secret plans');
    expect((await request('/msg_route_shared', { workspaceId: WS })).status).toBe(200);
  });
});
