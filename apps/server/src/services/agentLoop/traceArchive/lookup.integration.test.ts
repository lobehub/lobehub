import { eq } from 'drizzle-orm';
import { afterEach, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, messages, topics, users } from '@/database/schemas';

import { byMessage } from './lookup';

const db = await getTestDB();
const userId = 'trace-lookup-owner';
const topicId = 'tpc_lookup';
const messageId = 'msg_lookup';
const scope = { userId, db };

afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

it('pages all matching turns including equal timestamps and rejects foreign, visitor and detached anchors', async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values({ id: topicId, userId });
  await db.insert(messages).values({ id: messageId, userId, topicId, role: 'user', content: 'x' });
  const data = {
    topicId,
    userId,
    status: 'done' as const,
    createdAt: new Date(1000),
    appContext: { sourceMessageId: messageId },
  };
  await db.insert(agentOperations).values([
    ...Array.from({ length: 103 }, (_, i) => ({
      ...data,
      id: 'op_lookup_' + String(i).padStart(3, '0'),
    })),
    { ...data, id: 'op_denied', metadata: { loop: { agentShare: {} } } },
    { ...data, id: 'op_other_msg', appContext: { sourceMessageId: 'msg_other' } },
  ]);
  const page = await byMessage(scope, messageId);
  expect(page).toHaveLength(101);
  const more = await byMessage(scope, messageId, topicId, page[99].operationId);
  expect(more.map((row) => row.operationId)).toEqual([
    'op_lookup_002',
    'op_lookup_001',
    'op_lookup_000',
  ]);
  expect(new Set([...page.slice(0, 100), ...more].map((row) => row.operationId)).size).toBe(103);
  expect(await byMessage({ ...scope, userId: 'other' }, messageId)).toEqual([]);
  for (const cursor of ['op_other_msg', 'op_denied', 'op_unknown'])
    expect(await byMessage(scope, messageId, topicId, cursor)).toEqual([]);
  await db.update(messages).set({ isDeleted: true }).where(eq(messages.id, messageId));
  expect(await byMessage(scope, messageId)).toEqual([]);
});

it.each(['assistant', 'tool'])('finds the turn a later %s message belongs to', async (role) => {
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values({ id: topicId, userId });
  await db.insert(messages).values({
    content: 'x',
    id: messageId,
    metadata: { operationId: 'op_1798459200000_agt_a_tpc_lookup_go_0123456789abcdef' } as never,
    role,
    topicId,
    userId,
  });
  const row = { metadata: { loop: { assistantMessageId: 'msg_first' } }, topicId, userId };
  await db.insert(agentOperations).values([
    { ...row, id: 'op_1798459200000_agt_a_tpc_lookup_go_0123456789abcdef', status: 'done' },
    { ...row, id: 'op_1798459200000_agt_a_tpc_other_go_0123456789abcdef', status: 'done' },
  ]);
  expect((await byMessage(scope, messageId)).map((turn) => turn.operationId)).toEqual([
    'op_1798459200000_agt_a_tpc_lookup_go_0123456789abcdef',
  ]);
});
