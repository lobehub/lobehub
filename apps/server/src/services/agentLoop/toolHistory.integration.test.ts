import { create } from '@bufbuild/protobuf';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { acceptInput } from '@/database/models/agentTurn/commands';
import {
  completeTool,
  registerTools,
  toolPredicate,
} from '@/database/models/agentTurn/toolRequests';
import {
  agentOperations,
  asyncTasks,
  messagePlugins,
  messages,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import { ProposalSchema, ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { loadSpine, persistHistory } from './history';
import { encode, loopState, scopeKey, sha256 } from './state';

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
  deploymentId: 'test-cold',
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

async function complete(value = result, delayed = false, reason = '', consumed = false) {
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
  const state = loopState(row, 'test-cold')!;
  const resultJson = JSON.stringify(value);
  const proposal = create(ProposalSchema, {
    actionId,
    dispatchId,
    ownerTurn: turnId,
    originTurn: turnId,
    attemptId: 'first',
    call,
  });
  await registerTools(db, scope, [
    {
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
    },
  ]);
  const receipt = create(ReceiptSchema, {
    actionId,
    dispatchId,
    resultJson,
    receiptId: 'receipt',
    status: 'completed',
    resultDigest: Buffer.from(sha256(resultJson), 'hex'),
  });
  await completeTool(db, scope, {
    actionId,
    dispatchId,
    receiptId: 'receipt',
    acceptedSeq: 2,
    digest: 'digest',
    receipt: encode(ReceiptSchema, receipt),
  });
  const steer = { id: 'msg_turn_steer', role: 'user', content: 'still here' };
  if (reason) {
    state.acceptedSeq = 3;
    const command = create(CommandSchema, {
      seq: 3n,
      commandId: 'extra-input',
      kind: 'steer',
      messageId: steer.id,
      text: steer.content,
    });
    await acceptInput(db, scope, {
      command: encode(CommandSchema, command),
      commandId: command.commandId,
      digest: 'digest',
      kind: command.kind,
      scopeKey: scopeKey(scope),
      seq: 3,
      turnId,
    });
  }
  const tail = await persistHistory(
    { db, row, state },
    create(ModelResultSchema, {
      finishReason: reason,
      runs: [
        {
          iterationNo: 1,
          attemptId: 'first',
          actionIds: [actionId],
          response: { role: 'assistant', id: 'first', toolCalls: [call] },
        },
        ...(!reason || consumed
          ? [
              {
                iterationNo: 2,
                attemptId: 'second',
                inputs: [
                  {
                    role: 'tool',
                    toolCallId: call.id,
                    id: actionId + (delayed ? '/1' : '/3'),
                    content: delayed ? JSON.stringify(ack) : resultJson,
                  },
                  ...(consumed ? [steer] : []),
                ],
                response: { role: 'assistant', id: 'second', content: 'answer' },
              },
            ]
          : []),
        ...(delayed
          ? [
              {
                iterationNo: 3,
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
  it('does not publish or authorize an unregistered over-budget proposal', async () => {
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
    const state = loopState(row, 'test-cold')!;
    const reply = create(ModelResultSchema, {
      finishReason: 'max_steps',
      runs: [
        {
          iterationNo: 1,
          attemptId: 'first',
          response: { role: 'assistant', id: 'first', toolCalls: [call] },
        },
      ],
    });
    const tail = await persistHistory({ db, row, state }, reply, plan, undefined, null);
    expect(tail).toBe(assistantMessageId);
    expect(reply.runs[0].response?.toolCalls[0].id).toBe(call.id);
    const [message] = await db.select().from(messages).where(eq(messages.id, assistantMessageId));
    expect(message.content).toMatch(/step limit/);
    expect(message.tools).toBeNull();
    expect(message.error).toBeNull();
  });

  it.each(['tool_call_repeat_limit', 'max_steps', 'interrupted'])(
    'closes an outstanding tool exchange and preserves unconsumed steers at %s',
    async (reason) => {
      await complete(result, false, reason);
      const history = await read();
      expect(history.map((entry) => entry.role)).toEqual([
        'user',
        'assistant',
        'tool',
        'user',
        'assistant',
        'user',
      ]);
      expect(history[1].toolCalls.map((item) => item.id)).toEqual([call.id]);
      expect(history[2].toolCallId).toBe(call.id);
      expect(JSON.parse(history[2].content)).toEqual(result);
      expect(history[3].content).toBe('still here');
      expect(history[4].content).toMatch(
        reason === 'interrupted' ? /^$/ : reason === 'max_steps' ? /step limit/ : /no progress/,
      );
      const rows = await db.select().from(messages).where(eq(messages.topicId, topicId));
      expect(rows.filter((m) => m.role === 'assistant' && m.usage)).toHaveLength(0);
      const [card] = await db
        .select()
        .from(messagePlugins)
        .where(eq(messagePlugins.id, history[2].id));
      expect(card.state).toMatchObject({ status: 'completed', summary: 'structured detail' });
    },
  );

  it('does not duplicate the last result or steer when it was consumed before a stop', async () => {
    await complete(result, false, 'stopped', true);
    const history = await read();
    expect(history.filter((m) => m.role === 'tool')).toHaveLength(1);
    expect(history.filter((m) => m.content === 'still here')).toHaveLength(1);
    expect(history.at(-2)?.content).toBe('answer');
  });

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
    await db
      .update(asyncTasks)
      .set({ metadata: sql`${asyncTasks.metadata} - 'receipt'` })
      .where(toolPredicate(actionId));
    await expect(read()).rejects.toThrow('MISSING_TOOL_RECEIPT');
  });

  it('refuses a corrupt receipt on a matching logical action', async () => {
    const receipt = await complete();
    receipt.resultJson = JSON.stringify({ ...result, state: { summary: 'forged' } });
    await db
      .update(asyncTasks)
      .set({
        metadata: sql`jsonb_set(${asyncTasks.metadata},'{receipt}',to_jsonb(${encode(ReceiptSchema, receipt)}::text))`,
      })
      .where(toolPredicate(actionId));
    await expect(read()).rejects.toThrow('INVALID_TOOL_RECEIPT');
  });
});

it('recovers a large original result from PostgreSQL without any cache or trace object', async () => {
  const value = { ...result, content: '机密 tool output '.repeat(8192) };
  await complete(value);
  expect(JSON.parse((await tool()).content)).toEqual(value);
});
