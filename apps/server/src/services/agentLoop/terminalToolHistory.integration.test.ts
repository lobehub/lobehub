import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { LOADING_FLAT } from '@lobechat/const';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentOperations,
  agents,
  messagePlugins,
  messages,
  topics,
  users,
} from '@/database/schemas';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ProposalSchema, ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { ModelResultSchema, RunRecordSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { bindEpoch, bindRuntime } from './execution';
import { completeTool, registerTools } from './execution/toolRequests';
import { ensureAssistant, persistHistory, saveAssistant } from './history';
import { loadSpine } from './loadSpine';
import { encode, loopState, sha256, stateSchema } from './state';
import { finishToolCard, openToolCard } from './toolCard';
import { writeState } from './transaction';
import { testClaim } from './turnFixture';

const db = await getTestDB();
const userId = 'spine-tool-owner';
const agentId = 'spine-agent';
const topicId = 'tpc_spine_tool';
const turnId = 'op_spine_tool';
const sourceMessageId = 'msg_spine_user';
const assistantMessageId = 'msg_spine_call';
const actionId = 'spine-action';
const dispatchId = 'spine-dispatch';
const call = { id: 'spine-call', name: 'inspect', argumentsJson: '{}' };
const scope = { userId, agentId, topicId, workspaceId: null };
const plan = create(PlanSchema, {
  generation: 2n,
  tools: [{ name: call.name, namespace: 'builtin', apiName: 'inspect' }],
});
const read = (state = {}) => loadSpine({ db, row: scope, state }, plan, 'msg_spine_done');
const result = { content: 'display', success: true, state: { summary: 'structured detail' } };
const loop = {
  assistantMessageId,
  deploymentId: 'test-cold',
  branchId: 'branch',
  commandDigest: 'digest',
  pending: false,
  phase: 'committed',
};

beforeEach(async () => {
  testClaim(turnId);
  bindRuntime(db, { LOOP_DEPLOYMENT_ID: loop.deploymentId } as LoopDeployment);
  bindEpoch(db, turnId, 1n);
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
  await db.insert(topics).values({ id: topicId, agentId, userId });
  await db.insert(messages).values([
    { ...scope, id: sourceMessageId, role: 'user', content: 'inspect' },
    { ...scope, id: assistantMessageId, parentId: sourceMessageId, role: 'assistant' },
  ]);
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.id, turnId));
  await db.delete(users).where(eq(users.id, userId));
});

async function complete(reason: string, consumed = false) {
  const [row] = await db
    .insert(agentOperations)
    .values({
      ...scope,
      id: turnId,
      status: 'running',
      appContext: { sourceMessageId },
      metadata: { loop },
    })
    .returning();
  const state = stateSchema.parse({ ...loop, phase: 'dispatched', epoch: 1 });
  const turn = { db, row, state };
  const first = create(RunRecordSchema, {
    iterationNo: 1,
    attemptId: 'first',
    actionIds: [actionId],
    response: { role: 'assistant', id: 'first', toolCalls: [call] },
  });
  await saveAssistant(turn, first, plan, undefined);
  const proposal = create(ProposalSchema, {
    actionId,
    dispatchId,
    ownerTurn: turnId,
    originTurn: turnId,
    attemptId: 'first',
    iterationNo: 1,
    call,
  });
  const [registered] = await registerTools(db, scope, [
    {
      id: actionId,
      dispatchId,
      ownerTurn: turnId,
      originTurn: turnId,
      status: 'claimed',
      deadline: new Date(),
      proposal: encode(ProposalSchema, proposal),
      executor: 'builtin',
      registrationId: 'register',
      registrationDigest: 'digest',
      version: 2,
      waitInTurn: true,
    },
  ]);
  await openToolCard(turn, registered, plan.tools[0]);
  const resultJson = JSON.stringify(result);
  const receipt = create(ReceiptSchema, {
    actionId,
    dispatchId,
    resultJson,
    receiptId: 'receipt',
    status: 'completed',
    resultDigest: Buffer.from(sha256(resultJson), 'hex'),
  });
  const completed = await completeTool(
    db,
    row,
    {
      actionId,
      dispatchId,
      receiptId: 'receipt',
      acceptedSeq: 2,
      digest: 'digest',
      receipt: encode(ReceiptSchema, receipt),
    },
    { status: 'completed', version: 3 },
  );
  await finishToolCard(turn, completed, receipt);
  const steer = { id: 'msg_turn_steer', role: 'user', content: 'still here' };
  await db
    .insert(messages)
    .values({ ...scope, ...steer, parentId: turn.state.tailMessageId, metadata: { steer: true } });
  await writeState(turn, { ...turn.state, acceptedSeq: 3, tailMessageId: steer.id });
  await ensureAssistant(turn, 2);
  const runs = [first];
  if (consumed)
    runs.push(
      create(RunRecordSchema, {
        iterationNo: 2,
        attemptId: 'second',
        response: { role: 'assistant', id: 'second', content: 'answer' },
        inputs: [
          { role: 'tool', toolCallId: call.id, id: actionId + '/3', content: result.content },
          steer,
        ],
      }),
    );
  const tail = await persistHistory(
    turn,
    create(ModelResultSchema, { finishReason: reason, runs }),
    plan,
    undefined,
    null,
  );
  await db
    .insert(messages)
    .values({ ...scope, id: 'msg_spine_done', role: 'user', parentId: tail, content: 'next' });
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

  it.each([
    'tool_call_repeat_limit',
    'tool_name_unresolved',
    'max_steps',
    'deadline',
    'interrupted',
  ])(
    'closes an outstanding tool exchange and preserves unconsumed steers at %s',
    async (reason) => {
      await complete(reason);
      const history = await read();
      // An answer that never started is a placeholder, and is not replayed.
      const answered = reason !== 'interrupted';
      expect(history.map((entry) => entry.role)).toEqual([
        'user',
        'assistant',
        'tool',
        'user',
        ...(answered ? ['assistant'] : []),
        'user',
      ]);
      expect(history[1].toolCalls.map((item) => item.id)).toEqual([call.id]);
      expect(history[2].toolCallId).toBe(call.id);
      expect(history[2].content).toBe(result.content);
      expect(history[3].content).toBe('still here');
      if (answered)
        expect(history[4].content).toMatch(
          {
            deadline: /time limit/,
            max_steps: /step limit/,
            tool_name_unresolved:
              /^Stopped after 3 consecutive replies called tools that do not exist\.$/,
          }[reason] ?? /no progress/,
        );
      const rows = await db.select().from(messages).where(eq(messages.topicId, topicId));
      expect(rows.filter((m) => m.role === 'assistant' && m.usage)).toHaveLength(0);
      const [card] = await db
        .select()
        .from(messagePlugins)
        .where(eq(messagePlugins.id, history[2].id));
      expect(card.state).toEqual({ summary: 'structured detail' });
    },
  );

  it('keeps a stopped placeholder on screen without replaying it to the next model', async () => {
    await complete('stopped');
    const rows = await db.select().from(messages).where(eq(messages.topicId, topicId));
    const next = rows.find((m) => m.id === 'msg_spine_done');
    const stopped = rows.find((m) => m.id === next?.parentId);
    expect(stopped).toMatchObject({
      content: LOADING_FLAT,
      metadata: { interruptedMidStream: true },
    });
    expect(rows.find((m) => m.id === assistantMessageId)?.metadata).toMatchObject({
      interruptedMidStream: false,
    });
    const history = await read();
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user', 'user']);
    expect(history.slice(-2).map((m) => m.content)).toEqual(['still here', 'next']);
  });

  it('does not duplicate the last result or steer when it was consumed before a stop', async () => {
    await complete('stopped', true);
    const history = await read();
    expect(history.filter((m) => m.role === 'tool')).toHaveLength(1);
    expect(history.filter((m) => m.content === 'still here')).toHaveLength(1);
    expect(history.at(-2)?.content).toBe('answer');
  });
});
