import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentLoopActions,
  agentLoopReceipts,
  agentOperations,
  messagePlugins,
  messages,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import { ProposalSchema, ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { loadSpine, persistHistory } from './history';
import { encode, loopState, sha256 } from './state';

const db = await getTestDB();
const userId = 'spine-tool-owner';
const collaborator = 'spine-tool-collaborator';
const workspaceId = 'spine-tool-workspace';
const topicId = 'tpc_spine_tool';
const turnId = 'op_spine_tool';
const sourceMessageId = 'msg_spine_user';
const assistantMessageId = 'msg_spine_call';
const actionId = 'spine-action';
const dispatchId = 'spine-dispatch';
const call = { id: 'spine-call', name: 'inspect', argumentsJson: '{}' };
const scope = { userId, topicId, workspaceId: null };
const plan = create(PlanSchema, {
  generation: 2n,
  tools: [{ name: call.name, namespace: 'builtin', apiName: 'inspect' }],
});
const read = (state = {}) => loadSpine({ db, row: scope, state }, plan, 'msg_spine_done');
const tool = async () => (await read()).find((entry) => entry.role === 'tool')!;
const result = { content: 'display', success: true, state: { summary: 'structured detail' } };
const ack = { actionId, executed: false, status: 'pending_approval' };
const loop = {
  assistantMessageId,
  deploymentId: 'test',
  branchId: 'branch',
  commandDigest: 'digest',
  pending: false,
  phase: 'committed',
};

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values({ id: topicId, userId });
  await db.insert(messages).values([
    { ...scope, id: sourceMessageId, role: 'user', content: 'inspect' },
    { ...scope, id: assistantMessageId, parentId: sourceMessageId, role: 'assistant' },
  ]);
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.id, turnId));
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(eq(users.id, collaborator));
  await db.delete(users).where(eq(users.id, userId));
});

async function complete(value = result, delayed = false) {
  const [row] = await db
    .insert(agentOperations)
    .values({
      ...scope,
      id: turnId,
      status: 'done',
      appContext: { sourceMessageId },
      metadata: { loop },
    })
    .returning();
  const state = loopState(row, 'test')!;
  const resultJson = JSON.stringify(value);
  const proposal = create(ProposalSchema, {
    actionId,
    dispatchId,
    ownerTurn: turnId,
    originTurn: turnId,
    attemptId: 'first',
    call,
  });
  await db.insert(agentLoopActions).values({
    id: actionId,
    dispatchId,
    ownerTurn: turnId,
    originTurn: turnId,
    status: 'completed',
    deadline: new Date(),
    proposal: encode(ProposalSchema, proposal),
    executor: 'builtin',
    registrationId: 'register',
    registrationDigest: 'digest',
    version: 3,
    waitInTurn: true,
  });
  const receipt = create(ReceiptSchema, {
    actionId,
    dispatchId,
    resultJson,
    receiptId: 'receipt',
    status: 'completed',
    resultDigest: Buffer.from(sha256(resultJson), 'hex'),
  });
  await db.insert(agentLoopReceipts).values({
    actionId,
    dispatchId,
    receiptId: 'receipt',
    acceptedSeq: 2,
    digest: 'digest',
    receipt: encode(ReceiptSchema, receipt),
  });
  const tail = await persistHistory(
    { db, row, state },
    create(ModelResultSchema, {
      runs: [
        {
          runNo: 1,
          attemptId: 'first',
          response: { role: 'assistant', id: 'first', toolCalls: [call] },
        },
        {
          runNo: 2,
          attemptId: 'second',
          inputs: [
            {
              role: 'tool',
              toolCallId: call.id,
              id: actionId + (delayed ? '/1' : '/3'),
              content: delayed ? JSON.stringify(ack) : resultJson,
            },
          ],
          response: { role: 'assistant', id: 'second', content: 'answer' },
        },
        ...(delayed
          ? [
              {
                runNo: 3,
                attemptId: 'third',
                inputs: [
                  { role: 'user', name: call.name, id: actionId + '/3', content: 'runtime event' },
                ],
                response: { role: 'assistant', id: 'third', content: 'later' },
              },
            ]
          : []),
      ],
    }),
    plan,
    undefined,
    null,
  );
  await db
    .insert(messages)
    .values({ ...scope, id: 'msg_spine_done', role: 'user', parentId: tail, content: 'next' });
  return receipt;
}

describe('durable tool inputs', () => {
  it.each(['', 'x'.repeat(96 * 1024)])(
    'restores the exact immediate result independently of the display card, case %#',
    async (content) => {
      const value = { ...result, content };
      await complete(value);
      const restored = await tool();
      expect(restored.content === JSON.stringify(value)).toBe(true);
      const [card] = await db
        .select({ content: messages.content, state: messagePlugins.state })
        .from(messages)
        .innerJoin(messagePlugins, eq(messages.id, messagePlugins.id))
        .where(eq(messages.id, restored.id));
      expect(card.content === content).toBe(true);
      expect(card.state).toEqual({ ...value.state, status: 'completed' });
    },
  );

  it('keeps the original acknowledgement and replays a late authorized result once', async () => {
    await complete(result, true);
    const history = await read();
    expect(JSON.parse(history.find((entry) => entry.role === 'tool')!.content)).toEqual(ack);
    expect(
      history
        .filter((entry) => entry.name === call.name && entry.role === 'user')
        .map((entry) => JSON.parse(entry.content)),
    ).toMatchObject([{ actionId, result }]);
  });

  it('honors a later edit instead of resurrecting the old receipt', async () => {
    await complete();
    await db
      .update(messages)
      .set({ content: 'edited' })
      .where(eq(messages.id, (await tool()).id));
    expect((await tool()).content).toBe('edited');
  });

  it.each([false, true])(
    'does not reattach restricted evidence after an operation is re-scoped, delayed=%s',
    async (delayed) => {
      await complete(result, delayed);
      await db
        .update(agentOperations)
        .set({
          metadata: {
            loop: {
              ...loop,
              agentShare: { visitorUserId: 'visitor', agentId: 'agent', shareId: 'share' },
            },
          },
        })
        .where(eq(agentOperations.id, turnId));
      expect(JSON.stringify(await read())).not.toContain(result.state.summary);
    },
  );

  it.each([false, true])(
    'keeps workspace-visible cards separate from private receipts, delayed=%s',
    async (delayed) => {
      await complete(result, delayed);
      await db.insert(users).values({ id: collaborator });
      await db
        .insert(workspaces)
        .values({ id: workspaceId, name: 'Tool', slug: workspaceId, primaryOwnerId: userId });
      await db.insert(workspaceMembers).values([
        { userId, workspaceId, role: 'owner' },
        { userId: collaborator, workspaceId },
      ]);
      await db.update(topics).set({ workspaceId }).where(eq(topics.id, topicId));
      await db.update(agentOperations).set({ workspaceId }).where(eq(agentOperations.id, turnId));
      await db.update(messages).set({ workspaceId }).where(eq(messages.topicId, topicId));
      await db.update(messagePlugins).set({ workspaceId }).where(eq(messagePlugins.userId, userId));
      const as = (userId: string) =>
        loadSpine({ db, row: { workspaceId, userId, topicId }, state: {} }, plan, 'msg_spine_done');
      expect(JSON.stringify(await as(userId))).toContain(result.state.summary);
      const shared = await as(collaborator);
      expect(JSON.stringify(shared)).not.toContain(result.state.summary);
      expect(shared.find((entry) => entry.role === 'tool')?.content).toContain(
        delayed ? ack.status : result.content,
      );
    },
  );

  it('reports a missing completed receipt instead of treating it as an empty success', async () => {
    await complete({ ...result, content: '' });
    await db.delete(agentLoopReceipts).where(eq(agentLoopReceipts.actionId, actionId));
    await expect(read()).rejects.toThrow('MISSING_TOOL_RECEIPT');
  });

  it('refuses a corrupt receipt on a matching logical action', async () => {
    const receipt = await complete();
    receipt.resultJson = JSON.stringify({ ...result, state: { summary: 'forged' } });
    await db
      .update(agentLoopReceipts)
      .set({ receipt: encode(ReceiptSchema, receipt) })
      .where(eq(agentLoopReceipts.actionId, actionId));
    await expect(read()).rejects.toThrow('INVALID_TOOL_RECEIPT');
  });
});
