// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `/api/v1/agent/inbox` over real HTTP on PGlite: real auth middleware, an inbox key as a real
 * `api_keys` row, the controller and `AgentInboxService`.
 */
Object.assign(process.env, { NODE_ENV: process.env.NODE_ENV ?? 'test' });
process.env.KEY_VAULTS_SECRET ??= Buffer.alloc(32, 7).toString('base64');

const holder = vi.hoisted(() => ({ notify: vi.fn(), serverDB: undefined as unknown }));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => holder.serverDB,
}));

// Posting the reply settles the run through `agentNotify`; its own tests cover that.
vi.mock('@/server/routers/lambda/agentNotify', () => ({
  createAgentNotifyRouter: () => ({ createCaller: () => ({ notify: holder.notify }) }),
}));

const { agentInboxScope } = await import('@lobechat/const/apiKeyScope');
const { getTestDB } = await import('@/database/core/getTestDB');
const { agentOperations, agents, apiKeys, topics, users } = await import('@/database/schemas');
const { eq } = await import('drizzle-orm');
const { buildRouteApp, json, seedUsersAndKeys } = await import('./__tests__/pglite-harness');
const AgentInboxRoutes = (await import('./agent-inbox.route')).default;

const serverDB = await getTestDB();
holder.serverDB = serverDB;

const { call } = buildRouteApp({ 'agent/inbox': AgentInboxRoutes });

const OWNER = 'inbox-route-owner';
const AGENT = 'agt_inbox_route';
const KEY = 'sk-lh-inboxrouteagent1';
const RUN = 'op_inbox_route_1';

beforeEach(async () => {
  holder.notify.mockReset().mockResolvedValue({ messageId: 'msg_1' });
  await serverDB.delete(agentOperations);
  await serverDB.delete(topics);
  await serverDB.delete(agents);
  await serverDB.delete(apiKeys);
  await serverDB.delete(users);
  await seedUsersAndKeys(serverDB, [OWNER], [[KEY, OWNER, [agentInboxScope(AGENT)]]]);
  await serverDB.insert(agents).values({
    agencyConfig: {
      heterogeneousProvider: { delivery: 'inbox', externalAgentId: 'dot', type: 'external' },
    } as never,
    id: AGENT,
    title: 'Dot',
    userId: OWNER,
  });
  await serverDB.insert(topics).values({ id: 'tpc_inbox_route', userId: OWNER });
  await serverDB.insert(agentOperations).values({
    agentId: AGENT,
    id: RUN,
    metadata: {
      externalInbox: {
        channel: true,
        prompt: 'Say hi',
        queuedAt: new Date().toISOString(),
        state: 'pending',
      },
    },
    status: 'running' as never,
    topicId: 'tpc_inbox_route',
    userId: OWNER,
  });
});

describe('POST /agent/inbox/runs/:id/reply', () => {
  it('lists the queued run with the inbox key', async () => {
    const res = await call('/agent/inbox/runs', { key: KEY });
    expect(res.status).toBe(200);
    expect((await json(res)).data.runs.map((run: { id: string }) => run.id)).toEqual([RUN]);
  });

  it('reads the run id from the path', async () => {
    const res = await call(`/agent/inbox/runs/${RUN}/reply`, {
      body: { content: 'Hello' },
      key: KEY,
      method: 'POST',
    });

    expect(res.status).toBe(200);
    expect(holder.notify).toHaveBeenCalled();
  });

  it('answers 404 for a run that is not in the inbox, not a 500', async () => {
    const res = await call('/agent/inbox/runs/op_missing/reply', {
      body: { content: 'Hello' },
      key: KEY,
      method: 'POST',
    });

    expect(res.status).toBe(404);
    expect(holder.notify).not.toHaveBeenCalled();
  });
});

describe('POST /agent/inbox/runs/:id/typing', () => {
  it('takes the run and answers until when it shows the agent at work', async () => {
    const res = await call(`/agent/inbox/runs/${RUN}/typing`, { key: KEY, method: 'POST' });

    expect(res.status).toBe(200);
    const { expiresAt } = (await json(res)).data;
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
    const [row] = await serverDB
      .select({ metadata: agentOperations.metadata })
      .from(agentOperations)
      .where(eq(agentOperations.id, RUN));
    expect(row.metadata).toMatchObject({ externalInbox: { state: 'taken' } });
  });

  it('answers 409 for a run that already ended', async () => {
    await serverDB
      .update(agentOperations)
      .set({ status: 'done' as never })
      .where(eq(agentOperations.id, RUN));

    const res = await call(`/agent/inbox/runs/${RUN}/typing`, { key: KEY, method: 'POST' });

    expect(res.status).toBe(409);
  });
});

describe('POST /agent/inbox/runs/:id/decline', () => {
  it('ends the run without posting anything', async () => {
    const res = await call(`/agent/inbox/runs/${RUN}/decline`, {
      body: { reason: 'Not for me' },
      key: KEY,
      method: 'POST',
    });

    expect(res.status).toBe(200);
    expect(holder.notify).toHaveBeenCalledTimes(1);
    expect(holder.notify).toHaveBeenCalledWith(
      expect.objectContaining({ content: '', done: true }),
    );
  });

  it('answers 404 for a run that is not in the inbox', async () => {
    const res = await call('/agent/inbox/runs/op_missing/decline', {
      body: {},
      key: KEY,
      method: 'POST',
    });

    expect(res.status).toBe(404);
    expect(holder.notify).not.toHaveBeenCalled();
  });
});

describe('/agent/inbox/webhook', () => {
  it('reads no webhook where the server does not push', async () => {
    const res = await call('/agent/inbox/webhook', { key: KEY });

    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ webhook: null });
  });

  it('answers 501 to registering one where the server does not push', async () => {
    const res = await call('/agent/inbox/webhook', {
      body: { secret: 'a-webhook-key-of-enough-length', url: 'https://grok.example/hook' },
      key: KEY,
      method: 'PUT',
    });

    expect(res.status).toBe(501);
  });

  it('refuses a body without a key', async () => {
    const res = await call('/agent/inbox/webhook', {
      body: { url: 'https://grok.example/hook' },
      key: KEY,
      method: 'PUT',
    });

    expect(res.status).toBe(400);
  });

  it('removes idempotently', async () => {
    const res = await call('/agent/inbox/webhook', { key: KEY, method: 'DELETE' });

    expect(res.status).toBe(200);
  });
});
