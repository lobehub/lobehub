import { randomUUID } from 'node:crypto';

import { eq, inArray } from 'drizzle-orm';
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

import { archiveRoot } from './codec';

vi.mock('@/database/core/db-adaptor', async (original) => ({
  ...(await original<object>()),
  getServerDB: () => db,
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
const id = 'op_go_' + suffix;
const legacy = 'op_old_' + suffix;
const deploymentId = 'test';
const token = 't'.repeat(32);
const root = archiveRoot(JSON.stringify([workspaceId, userId]), id);
const key = root + 'snapshot-2.json.zst';
const legacyKey = 'agent-traces/' + agentId + '/' + topicId + '/' + legacy + '.json.zst';
const binding = { agentId, topicId, userId, workspaceId, threadId: null, sourceMessageId };
const ref = '1'.repeat(64);
const published = {
  operationId: id,
  ref,
  version: ref,
  root,
  revision: 2n,
  state: 'ready',
  expiresAtMs: BigInt(Date.now() + 1000000),
  coveredSeq: 3n,
  acceptedSeq: 3n,
  expectedSeq: 3n,
  exportKey: key,
};
const loop = { deploymentId, traceRef: root, tracePolicy: 'full', generation: 1 };
const item = { id, version: 2, key, ref };
const lookup = vi.hoisted(() => vi.fn());
vi.mock('./publications', () => ({ lookupTracePublications: lookup }));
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
  lookup.mockResolvedValue({ items: [published] });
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
  it('does not grant a private object based on a path, on another revision or on a detached topic', async () => {
    expect(
      await check([
        { ...item, key: legacyKey },
        { id: legacy, key },
      ]),
    ).toEqual({ allowed: [] });
    expect(await check([{ ...item, version: 1 }])).toEqual({ allowed: [] });
    expect(await check([{ ...item, ref: 'other' }], 'index')).toEqual({ allowed: [] });
    expect(await check([{ ...item, key: undefined }], 'step')).toEqual({ allowed: [id] });
    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
    expect(await check([item, { id: legacy, key: legacyKey }])).toEqual({ allowed: [] });
    await db.delete(topics).where(eq(topics.id, topicId));
    expect(await check([item, { id: legacy, key: legacyKey }])).toEqual({ allowed: [] });
  });
  it('withholds trigger text across a deleted message and rejects visitor and channel scopes', async () => {
    await db.update(messages).set({ isDeleted: true }).where(eq(messages.id, sourceMessageId));
    expect(await check()).toEqual({ allowed: [] });
    expect(await check([item], 'step')).toEqual({ allowed: [] });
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

  it('authorizes the first published export and supersedes it without a database update', async () => {
    const stable = root + 'snapshot.json.zst';
    await update({ traceS3Key: stable });
    for (const [exportKey, exportRevision] of [
      [stable, 0],
      [key, 2],
    ] as const) {
      lookup.mockResolvedValue({ items: [{ ...published, exportKey }] });
      expect(await check([{ ...item, key: exportKey }])).toEqual({ allowed: [id] });
      expect(await check([{ ...item, key: exportKey === key ? stable : key }])).toEqual({
        allowed: [],
      });
      const status = await post([{ id }], { purpose: 'status', lookup: true });
      expect(await status.json()).toMatchObject({
        publications: [{ id, exported: true, exportRevision }],
      });
    }
  });
  it('rechecks the frozen tenant namespace and hides false or stale coverage', async () => {
    const { currentGoSnapshot, currentGoSnapshots } = await import('./authority');
    expect(await currentGoSnapshot(db, id, deploymentId)).toBe(key);
    expect(await currentGoSnapshots(db, [id, id, legacy], deploymentId)).toEqual(
      new Map([[id, key]]),
    );
    for (const changes of [
      { state: 'revoked' },
      { expectedSeq: 5n },
      { exportKey: legacyKey },
      { root: root + 'other/' },
      { ref: 'x' },
    ]) {
      lookup.mockResolvedValue({ items: [{ ...published, ...changes }] });
      expect(await currentGoSnapshot(db, id, deploymentId)).toBeUndefined();
      expect(await check()).toEqual({ allowed: [] });
    }
    lookup.mockResolvedValue({ items: [published] });
    await update({ metadata: { loop: { ...loop, traceRef: 'agent-traces/v1/foreign/' } } });
    expect(await check()).toEqual({ allowed: [] });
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

  it('rejects stale policies, expiry, revocation and foreign deployments on a completed turn', async () => {
    for (const changes of [
      { tracePolicy: 'off' },
      { accessRevoked: true },
      { deploymentId: 'other' },
    ]) {
      await update({ metadata: { loop: { ...loop, ...changes } } });
      expect(await check()).toEqual({ allowed: [] });
    }
    await update({ metadata: { loop } });
    lookup.mockResolvedValue({ items: [{ ...published, expiresAtMs: 1n }] });
    expect(await check()).toEqual({ allowed: [] });
  });
});
