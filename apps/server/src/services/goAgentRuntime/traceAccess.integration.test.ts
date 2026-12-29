import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations as op, topics, users } from '@/database/schemas';
import app from '@/server/router-hono/goAgentRuntimeApi';

import { MemoryObjects, openFixture } from './traceArchive/fixture.testHelper';
import { turnTraceStores } from './traceArchive/storage';

vi.mock('@/database/core/db-adaptor', async (original) => ({
  ...(await original<object>()),
  getServerDB: () => db,
}));
vi.mock('./traceArchive/storage', async (original) => ({
  ...(await original<object>()),
  turnTraceStores: vi.fn(),
}));
vi.mock('@/libs/trpc/lambda/context', () => ({ createLambdaContext: vi.fn() }));
vi.mock('@/server/services/aiAgent', () => ({ AiAgentService: class {} }));
vi.mock('@/server/services/goAgentRuntime/api', () => ({
  goAgentRuntimeApi: {},
  pendingQuery: {},
  ticket: {},
}));

const db = await getTestDB();
const token = 't'.repeat(32);
const { fixture, operation, stores } = openFixture('conversation', 'recording');
const { agentId, id, topicId, userId } = operation;
const legacy = 'op_trace_access_old';

const read = async (request: object, secret = token) => {
  const res = await app.request('/internal/trace-access', {
    body: JSON.stringify({ deploymentId: 'test', ...request }),
    headers: { 'authorization': 'Bearer ' + secret, 'content-type': 'application/json' },
    method: 'POST',
  });
  return { body: await res.json(), status: res.status };
};

beforeEach(async () => {
  vi.mocked(turnTraceStores).mockReturnValue(stores);
  // Nothing else is configured: reading needs neither a gateway nor a worker.
  vi.stubEnv('AGENT_RUNTIME_DEPLOYMENT_ID', 'test');
  vi.stubEnv('AGENT_RUNTIME_TRACE_READ_TOKEN', token);
  vi.stubEnv('AGENT_RUNTIME_SERVICE_TOKEN', 's'.repeat(32));
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values({ id: topicId, userId });
  await db.insert(op).values([
    {
      id,
      metadata: { turn: { deploymentId: 'test', generation: 1, tracePolicy: 'full' } },
      status: 'running',
      topicId,
      userId,
    },
    { id: legacy, status: 'running', userId },
  ]);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await db.delete(op).where(inArray(op.id, [id, legacy]));
  await db.delete(users).where(eq(users.id, userId));
});

describe('steps of a running turn for DC', () => {
  it('returns them, also when the conversation was deleted since', async () => {
    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
    const index = await read({ index: { id } });
    expect(index).toMatchObject({ body: { covered: 3, state: 'recording' }, status: 200 });
    const step = { id, requests: true, stepIndex: 2, version: index.body.version };
    const { body } = await read({ step });
    expect(body.requests).toEqual([{ body: fixture.sent['call-2'], llmCallId: 'call-2' }]);
    expect((await read({ step: { ...step, stepIndex: 9 } })).status).toBe(404);
  });

  it('is only open to its own key, for this deployment', async () => {
    const index = { id };
    expect((await read({ index }, 's'.repeat(32))).status).toBe(403);
    expect((await read({ deploymentId: 'elsewhere', index })).status).toBe(403);
    vi.stubEnv('AGENT_RUNTIME_TRACE_READ_TOKEN', 's'.repeat(32));
    expect((await read({ index }, 's'.repeat(32))).status).toBe(403);
  });

  it('refuses the previous engine, unknown runs and unbounded pages', async () => {
    expect((await read({ index: { id: legacy } })).status).toBe(400);
    expect((await read({ index: { id, limit: 101 } })).status).toBe(400);
    expect(
      (await read({ index: { id: 'op_1798459200000_agt_a_tpc_unknown_go_0123456789abcdef' } }))
        .status,
    ).toBe(404);
    vi.mocked(turnTraceStores).mockReturnValue({ snapshots: new MemoryObjects() });
    expect((await read({ index: { id } })).status).not.toBe(200);
  });
});
