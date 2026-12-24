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

import { currentGoSnapshot, currentGoSnapshots } from './authority';
import { MemoryObjects, openFixture } from './fixture.testHelper';
import { traceRoot } from './operation';
import { loopTraceStores } from './storage';

vi.mock('./storage', async (original) => ({
  ...(await original<object>()),
  loopTraceStores: vi.fn(),
}));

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
const key = 'agent-traces/' + agentId + '/' + topicId + '/' + id + '.json.zst';
const legacyKey = 'agent-traces/' + agentId + '/' + topicId + '/' + legacy + '.json.zst';
// The columns as they are when a turn was accepted.
const loop = { deploymentId, generation: 1 };
let recordings: MemoryObjects;
const keys = async () => [...(await currentGoSnapshots(db, [id, id, legacy], deploymentId))];
const readable = [[id, key]];
const update = (changes: Partial<typeof op.$inferInsert>) =>
  db.update(op).set(changes).where(eq(op.id, id));
beforeEach(async () => {
  recordings = new MemoryObjects();
  vi.mocked(loopTraceStores).mockReturnValue({ recordings, snapshots: new MemoryObjects() });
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
  await db.delete(op).where(inArray(op.id, [id, legacy]));
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(eq(users.id, userId));
});
describe('the traces the product console may show', () => {
  it('checks the current membership', async () => {
    expect(await keys()).toEqual(readable);
    await db
      .update(workspaceMembers)
      .set({ deletedAt: new Date() })
      .where(eq(workspaceMembers.userId, userId));
    expect(await keys()).toEqual([]);
  });

  it('withholds a trace before the end or on a detached topic', async () => {
    await update({ completedAt: null });
    expect(await keys()).toEqual([]);
    await update({ completedAt: new Date() });
    expect(await keys()).toEqual(readable);
    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
    expect(await keys()).toEqual([]);
    await db.delete(topics).where(eq(topics.id, topicId));
    expect(await keys()).toEqual([]);
  });

  it('withholds it across a deleted message and rejects visitor and channel scopes', async () => {
    await db.update(messages).set({ isDeleted: true }).where(eq(messages.id, sourceMessageId));
    expect(await keys()).toEqual([]);
    await db.update(messages).set({ isDeleted: null }).where(eq(messages.id, sourceMessageId));
    await update({ metadata: { loop: { ...loop, agentShare: { visitorUserId: userId } } } });
    expect(await keys()).toEqual([]);
    await update({ metadata: { loop } });
    expect(await keys()).toEqual(readable);
    await db.update(topics).set({ senderId: userId }).where(eq(topics.id, topicId));
    expect(await keys()).toEqual([]);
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
      expect(await keys()).toEqual(readable);
      await db
        .update(resourcePermissions)
        .set({ accessLevel: 'view' })
        .where(eq(resourcePermissions.resourceId, agentId));
      expect(await keys()).toEqual([]);
    } finally {
      await db.delete(users).where(eq(users.id, owner));
    }
  });

  it('tells the product console where a finished trace is', async () => {
    const latest = `${traceRoot({ completedAt: null, id, traceS3Key: null, userId, workspaceId })}latest.json`;
    expect(await currentGoSnapshot(db, id, deploymentId)).toBe(key);
    expect(await keys()).toEqual(readable);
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
      expect(await keys()).toEqual([]);
    }
  });
  it('requires a binding on every Go source', async () => {
    await update({ appContext: { sourceMessageId } });
    expect(await keys()).toEqual([]);
  });

  it('rejects turns without a trace, revoked ones and those of other deployments', async () => {
    for (const changes of [
      { tracePolicy: 'off' },
      { accessRevoked: true },
      { deploymentId: 'other' },
    ]) {
      await update({ metadata: { loop: { ...loop, ...changes } } });
      expect(await keys()).toEqual([]);
    }
  });
});
