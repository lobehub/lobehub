import { randomUUID } from 'node:crypto';

import { eq, inArray, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentOperations as op,
  agents,
  messages,
  resourcePermissions,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import { sourceBinding } from '@/database/utils/operationSource';
import app from '@/server/router-hono/agentLoopApi';

import { MemoryObjects, openFixture } from './fixture.testHelper';
import { traceRoot } from './operation';
import { loopTraceStores } from './storage';

vi.mock('@/database/core/db-adaptor', async (original) => ({
  ...(await original<object>()),
  getServerDB: () => db,
}));
vi.mock('./storage', async (original) => ({
  ...(await original<object>()),
  loopTraceStores: vi.fn(),
}));
vi.mock('@/libs/trpc/lambda/context', () => ({ createLambdaContext: vi.fn() }));
vi.mock('@/server/services/aiAgent', () => ({ AiAgentService: class {} }));
vi.mock('@/server/services/agentLoop/api', () => ({ loopApi: {}, pendingQuery: {}, ticket: {} }));

const db = await getTestDB();
const suffix = randomUUID().slice(0, 8);
const userId = 'owner-' + suffix;
const workspaceId = 'ws-' + suffix;
const agentId = 'agent-' + suffix;
const topicId = 'topic-' + suffix;
const sourceMessageId = 'msg-' + suffix;
const id = 'op_go_' + randomUUID().replaceAll('-', '');
const legacy = 'op_old_' + suffix;
const deploymentId = 'test';
const token = 't'.repeat(32);
const key = 'agent-traces/' + agentId + '/' + topicId + '/' + id + '.json.zst';
const legacyKey = 'agent-traces/' + agentId + '/' + topicId + '/' + legacy + '.json.zst';
const binding = { agentId, topicId, userId, workspaceId, threadId: null, sourceMessageId };
// The columns as they are when a turn was accepted.
const loop = { deploymentId, generation: 1 };
const item = { id, key };
let recordings: MemoryObjects;
const post = (items: unknown[], changes: object = {}, secret = token) =>
  app.request('/internal/trace-access', {
    method: 'POST',
    headers: { 'authorization': 'Bearer ' + secret, 'content-type': 'application/json' },
    body: JSON.stringify({
      actorId: 'dc-owner',
      deploymentId,
      items,
      purpose: 'snapshot',
      ...changes,
    }),
  });
const check = async (items: unknown[] = [item], purpose = 'snapshot') => {
  const res = await post(items, { purpose });
  const result = await res.json();
  expect(res.status, JSON.stringify(result)).toBe(200);
  return result;
};
const update = (changes: Partial<typeof op.$inferInsert>) =>
  db.update(op).set(changes).where(eq(op.id, id));
beforeEach(async () => {
  recordings = new MemoryObjects();
  vi.mocked(loopTraceStores).mockReturnValue({ recordings, snapshots: new MemoryObjects() });
  for (const [k, v] of Object.entries({
    APP_URL: 'http://localhost:3010',
    LOOP_DEPLOYMENT_ID: deploymentId,
    LOOP_TRACE_READ_TOKEN: token,
    LOOP_SERVICE_TOKEN: 's'.repeat(32),
    LOOP_ADMIN_TOKEN: 'a'.repeat(32),
    LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
    LOOP_ENABLED_AGENTS: agentId,
    LOOP_ENABLED_USERS: userId,
    LOOP_GATEWAY_URL: 'http://localhost:8900',
    LOOP_WORKER_URL: 'http://localhost:8901',
  }))
    vi.stubEnv(k, v);
  await db.insert(users).values({ id: userId });
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: workspaceId, name: 'workspace', primaryOwnerId: userId });
  await db.insert(workspaceMembers).values({ userId, workspaceId, role: 'member' });
  await db.insert(agents).values({ id: agentId, userId, workspaceId });
  await db.insert(topics).values({ id: topicId, userId, agentId, workspaceId });
  await db.insert(messages).values({
    agentId,
    topicId,
    userId,
    workspaceId,
    id: sourceMessageId,
    role: 'user',
    content: 'never return this',
  });
  const base = {
    agentId,
    topicId,
    userId,
    workspaceId,
    completedAt: new Date(),
    status: 'done' as const,
  };
  await db.insert(op).values([
    {
      ...base,
      id,
      appContext: { sourceBinding: sourceBinding(base), sourceMessageId },
      metadata: { loop },
      traceS3Key: key,
    },
    { ...base, id: legacy, traceS3Key: legacyKey },
  ]);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await db.delete(op).where(inArray(op.id, [id, legacy]));
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(eq(users.id, userId));
});
describe('DC trace authorization on the primary', () => {
  it('rejects execution or stop tokens, wrong deployments, missing callers and unbounded requests', async () => {
    expect((await post([item], {}, 's'.repeat(32))).status).toBe(403);
    expect((await post([item], {}, 'a'.repeat(32))).status).toBe(403);
    expect((await post([item], { deploymentId: 'elsewhere' })).status).toBe(403);
    expect((await post([item], { actorId: '' })).status).toBe(400);
    expect(
      (await post(Array.from({ length: 33 }, (_, i) => ({ ...item, id: 'id' + i })))).status,
    ).toBe(400);
    vi.stubEnv('LOOP_TRACE_READ_TOKEN', 's'.repeat(32));
    expect((await post([item], {}, 's'.repeat(32))).status).toBe(403);
  });
  it('authorizes only the requested identities, then checks current membership again for both engines', async () => {
    const both = [item, { id: legacy, key: legacyKey }];
    expect(await check(both)).toEqual({ allowed: [id, legacy] });
    expect(await check([item], 'context-lint')).toEqual({ allowed: [id] });
    expect(await check([{ id, binding }], 'metadata')).toEqual({ allowed: [id] });
    expect(await check([{ id, binding: { ...binding, workspaceId: null } }], 'metadata')).toEqual({
      allowed: [],
    });
    await db
      .update(workspaceMembers)
      .set({ deletedAt: new Date() })
      .where(eq(workspaceMembers.userId, userId));
    expect(await check(both)).toEqual({ allowed: [] });
    expect(await check([{ id, binding }], 'metadata')).toEqual({ allowed: [] });
  });
  it('does not grant a private object based on a path, before the end or on a detached topic', async () => {
    expect(
      await check([
        { ...item, key: legacyKey },
        { id: legacy, key },
      ]),
    ).toEqual({ allowed: [] });
    await update({ completedAt: null });
    expect(await check()).toEqual({ allowed: [] });
    await update({ completedAt: new Date() });
    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
    expect(await check([item, { id: legacy, key: legacyKey }])).toEqual({ allowed: [] });
    await db.delete(topics).where(eq(topics.id, topicId));
    expect(await check([item, { id: legacy, key: legacyKey }])).toEqual({ allowed: [] });
  });
  it('withholds trigger text across a deleted message and rejects visitor and channel scopes', async () => {
    await db.update(messages).set({ isDeleted: true }).where(eq(messages.id, sourceMessageId));
    expect(await check()).toEqual({ allowed: [] });
    expect(await check([{ id, binding }], 'metadata')).toEqual({ allowed: [] });
    await db.update(messages).set({ isDeleted: null }).where(eq(messages.id, sourceMessageId));
    await update({
      metadata: { loop: { ...loop, agentShare: { visitorUserId: userId } } },
    });
    expect(await check()).toEqual({ allowed: [] });
    await update({ metadata: { loop } });
    await db.update(topics).set({ senderId: userId }).where(eq(topics.id, topicId));
    expect(await check()).toEqual({ allowed: [] });
  });
  it('checks the agent grant after completion, including when the workspace still exists', async () => {
    const owner = 'other-' + suffix;
    await db.insert(users).values({ id: owner });
    try {
      await db.insert(workspaceMembers).values({ userId: owner, workspaceId, role: 'admin' });
      await db
        .update(agents)
        .set({ userId: owner, visibility: 'public' })
        .where(eq(agents.id, agentId));
      await db
        .insert(resourcePermissions)
        .values({ workspaceId, resourceType: 'agent', resourceId: agentId, accessLevel: 'use' });
      const both = [item, { id: legacy, key: legacyKey }];
      expect(await check(both)).toEqual({ allowed: [id, legacy] });
      await db
        .update(resourcePermissions)
        .set({ accessLevel: 'view' })
        .where(eq(resourcePermissions.resourceId, agentId));
      expect(await check(both)).toEqual({ allowed: [] });
    } finally {
      await db.delete(users).where(eq(users.id, owner));
    }
  });

  it('tells the product console where a finished trace is', async () => {
    const { currentGoSnapshot, currentGoSnapshots } = await import('./authority');
    const latest = `${traceRoot({ completedAt: null, id, traceS3Key: null, userId, workspaceId })}latest.json`;
    const all = () => currentGoSnapshots(db, [id, id, legacy], deploymentId);
    expect(await currentGoSnapshot(db, id, deploymentId)).toBe(key);
    expect(await all()).toEqual(new Map([[id, key]]));
    expect(await currentGoSnapshot(db, id, 'other')).toBeUndefined();
    expect(await currentGoSnapshot(db, id)).toBeUndefined();

    // Go is still writing it.
    const sealed = { ...openFixture('conversation', 'sealed').latest, stage: null };
    recordings.putJson(latest, sealed);
    expect(await currentGoSnapshot(db, id, deploymentId)).toBeUndefined();
    recordings.putJson(latest, {
      ...sealed,
      snapshot: { key, revision: sealed.revision, writtenAt: sealed.publishedAt },
    });
    expect(await currentGoSnapshot(db, id, deploymentId)).toBe(key);

    for (const traceS3Key of [legacyKey, 'agent-traces/v1/a/' + id + '.json.zst', null]) {
      await update({ traceS3Key });
      expect(await currentGoSnapshot(db, id, deploymentId)).toBeUndefined();
      expect(await all()).toEqual(new Map());
    }
  });
  it('requires a binding on every Go source, and original null evidence on historical topic-less traces', async () => {
    await update({ appContext: { sourceMessageId } });
    expect(await check()).toEqual({ allowed: [] });
    await db.update(op).set({ topicId: null }).where(eq(op.id, legacy));
    expect(await check([{ id: legacy, key: legacyKey }])).toEqual({ allowed: [] });
    const source = { userId, workspaceId, agentId, topicId: null };
    await db
      .update(op)
      .set({ appContext: { sourceBinding: sourceBinding(source) } })
      .where(eq(op.id, legacy));
    expect(await check([{ id: legacy, key: legacyKey }])).toEqual({ allowed: [legacy] });
  });

  it('rejects turns without a trace, revoked ones and those of other deployments', async () => {
    for (const changes of [
      { tracePolicy: 'off' },
      { accessRevoked: true },
      { deploymentId: 'other' },
    ]) {
      await update({ metadata: { loop: { ...loop, ...changes } } });
      expect(await check()).toEqual({ allowed: [] });
    }
  });
});

describe('finding finished traces', () => {
  const hour = '2026122321';
  const prefix = `agent-traces/v1/index/${hour}/`;
  const entry = (operationId: string, changes: object = {}) =>
    recordings.putJson(`${prefix}${operationId}.json`, {
      completedAt: '2026-12-23T20:59:59.123Z',
      operationId,
      revision: 3,
      snapshotKey: key,
      ...changes,
    });
  const scan = async (request: object) => {
    const res = await post([], {
      ...request,
      items: undefined,
      purpose: 'context-lint',
      actorId: 'context-lint',
    });
    return { body: await res.json(), status: res.status };
  };
  const found = { completedAt: '2026-12-23T20:59:59.123Z', id, key, revision: 3 };

  it('lists an hour in pages and withholds what may not be read, without naming it', async () => {
    const foreign = (n: number) => `op_go_${String(n).repeat(32)}`;
    entry(id);
    // Of another deployment that shares the bucket, or removed since.
    entry(foreign(0));
    const all = await scan({ completed: { hour, limit: 10 } });
    expect(all).toEqual({ body: { items: [found], withheld: 1 }, status: 200 });

    const pages = [];
    let after: string | undefined;
    do {
      const { body } = await scan({ completed: { after, hour, limit: 1 } });
      pages.push(body);
      after = body.next;
    } while (after);
    expect(pages.flatMap(({ items }) => items)).toEqual([found]);

    // Another file than the one of the operation.
    entry(id, { snapshotKey: legacyKey });
    expect((await scan({ completed: { hour, limit: 10 } })).body.items).toEqual([]);
    entry(id);
    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
    expect((await scan({ completed: { hour, limit: 10 } })).body).toEqual({
      items: [],
      withheld: 2,
    });
    expect((await scan({ completed: { hour: '2026122322', limit: 10 } })).body.items).toEqual([]);
  });

  it('does not take a missing configuration or an outage for an empty hour', async () => {
    vi.mocked(loopTraceStores).mockReturnValue({ snapshots: new MemoryObjects() });
    expect((await scan({ completed: { hour, limit: 10 } })).status).toBe(503);
    vi.spyOn(recordings, 'listFileKeys').mockRejectedValue(new Error('timeout'));
    vi.mocked(loopTraceStores).mockReturnValue({ recordings, snapshots: new MemoryObjects() });
    expect((await scan({ completed: { hour, limit: 10 } })).status).toBe(503);
  });

  it('refuses paths, other callers and unbounded pages', async () => {
    for (const completed of [
      { hour: '../2026122', limit: 1 },
      { hour: '2026122324', limit: 1 },
      { after: '../x', hour, limit: 1 },
      { hour, limit: 257 },
    ])
      expect((await scan({ completed })).status).toBe(400);
    const res = await post([], {
      completed: { hour, limit: 1 },
      items: undefined,
      purpose: 'context-lint',
    });
    expect(res.status).toBe(400);
  });

  it('finds the traces of a cleaned hour by when their operations were created', async () => {
    const later = 'op_go_' + randomUUID().replaceAll('-', '');
    const at = '2001-02-03T04:05:06.123456Z';
    const createdAt = sql`${at}::timestamptz`;
    await db
      .update(op)
      .set({ createdAt: createdAt as never })
      .where(eq(op.id, id));
    const [row] = await db.select().from(op).where(eq(op.id, id));
    await db.insert(op).values({
      ...row,
      createdAt: sql`${'2001-02-03T04:05:06.123457Z'}::timestamptz` as never,
      id: later,
      traceS3Key: key.replace(id, later),
    });
    try {
      const range = { from: '2001-02-03T04:00:00Z', to: '2001-02-03T05:00:00Z' };
      const first = await scan({ backfill: { ...range, limit: 1 } });
      expect(first.body).toEqual({
        items: [{ completedAt: row.completedAt!.toISOString(), id, key }],
        next: { at, id },
        withheld: 0,
      });
      const second = await scan({ backfill: { ...range, after: first.body.next, limit: 1 } });
      expect(second.body.items).toMatchObject([{ id: later }]);
      const third = await scan({ backfill: { ...range, after: second.body.next, limit: 1 } });
      expect(third.body).toEqual({ items: [], withheld: 0 });
    } finally {
      await db.delete(op).where(eq(op.id, later));
    }
  });
});

describe('reading a trace for DC', () => {
  const read = async (request: object) => {
    const res = await post([], { ...request, items: undefined });
    return { body: await res.json(), status: res.status };
  };

  it('returns steps of the recording for as long as they may be read', async () => {
    const { fixture, operation, stores } = openFixture('conversation', 'recording');
    const own = operation.userId;
    vi.mocked(loopTraceStores).mockReturnValue(stores);
    const turn = operation.id;
    await db.insert(users).values({ id: own });
    try {
      await db.insert(agents).values({ id: operation.agentId, userId: own });
      await db
        .insert(topics)
        .values({ agentId: operation.agentId, id: operation.topicId, userId: own });
      const base = { agentId: operation.agentId, topicId: operation.topicId, userId: own };
      await db.insert(op).values({
        ...base,
        appContext: { sourceBinding: sourceBinding(base) },
        id: turn,
        metadata: { loop: { ...loop, tracePolicy: 'full' } },
        status: 'running',
      });
      const index = await read({ index: { id: turn }, purpose: 'index' });
      expect(index).toMatchObject({ body: { covered: 3, state: 'recording' }, status: 200 });
      const step = { id: turn, requests: true, stepIndex: 2, version: index.body.version };
      const { body } = await read({ purpose: 'step', step });
      expect(body.requests).toEqual([{ body: fixture.sent['call-2'], llmCallId: 'call-2' }]);
      expect(await read({ purpose: 'step', step: { ...step, stepIndex: 9 } })).toMatchObject({
        status: 404,
      });
      expect((await read({ purpose: 'step', step: { ...step, id: legacy } })).status).toBe(400);

      // The topic is removed while the segments are read.
      const get = stores.recordings.getFileByteArray.bind(stores.recordings);
      vi.spyOn(stores.recordings, 'getFileByteArray').mockImplementation(async (name) => {
        await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, operation.topicId));
        return get(name);
      });
      expect(await read({ purpose: 'step', step })).toEqual({
        body: { error: 'NOT_FOUND' },
        status: 404,
      });
    } finally {
      await db.delete(op).where(eq(op.id, turn));
      await db.delete(users).where(eq(users.id, own));
    }
  });
});
