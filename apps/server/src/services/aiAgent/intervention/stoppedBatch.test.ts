// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as review from '@/business/server/agent-run/agentInterventionReview';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { MessageModel } from '@/database/models/message';
import { agentOperations, messagePlugins, topics } from '@/database/schemas';
import { SignalResponseSchema, SignalStatus } from '@/server/modules/AgentLoop/proto/signal_pb';
import { clean, ids, seed, toolRow } from '@/server/services/agentLoop/host/host.testHelper';
import { dispatchTurnResolution } from '@/server/services/agentLoop/turn/decide';
import type { SignalInit } from '@/server/services/agentLoop/turn/services';
import { memoryStore } from '@/server/services/redis/loopHost';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { InterventionController } from './InterventionController';

const go = vi.hoisted(() => ({ signal: vi.fn() }));
vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));
vi.mock('@/business/server/agent-run/agentInterventionReview', { spy: true });
vi.mock('@/server/services/agentLoop/turn/services', () => ({
  turnServices: (db: unknown) => ({ db, signal: go.signal }),
}));

const db = await getTestDB();
const turn = 'op_go_0123456789abcdef0123456789abcdef';
const previous = 'op_previous';
const other = 'host-tool-2';
const interruptOperation = vi.fn(async () => true);

async function park(operationId: string, senderId?: string) {
  await seed(db, { operation: { id: operationId, status: 'waiting_for_human' } });
  await new MessageModel(db, ids.user).create(
    {
      agentId: ids.agent,
      content: '',
      parentId: ids.assistant,
      plugin: { apiName: 'b', arguments: '{}', identifier: 'x', type: 'builtin' } as never,
      role: 'tool',
      tool_call_id: 'call_2',
      topicId: ids.topic,
    },
    other,
  );
  for (const [itemIndex, id] of [ids.tool, other].entries())
    await db
      .update(messagePlugins)
      .set({
        intervention: {
          batchId: 'batch',
          itemIndex,
          operationId: 'turn',
          status: 'pending',
          stepIndex: 1,
        } as never,
      })
      .where(eq(messagePlugins.id, id));
  await mark({ operationId });
  if (senderId) await db.update(topics).set({ senderId }).where(eq(topics.id, ids.topic));
}

/** Changes what the cards say, keeping the rest of it. */
async function mark(values: object, id?: string) {
  for (const card of id ? [id] : [ids.tool, other]) {
    const { intervention } = await toolRow(db, card);
    await db
      .update(messagePlugins)
      .set({ intervention: { ...intervention, ...values } as never })
      .where(eq(messagePlugins.id, card));
  }
}

const cards = async () =>
  (await Promise.all([ids.tool, other].map((id) => toolRow(db, id)))).map(
    ({ content, intervention }) => ({ content, ...intervention, operationId: 'turn' }),
  );

type Stop = Parameters<InterventionController['stopPendingApproval']>[0];
const stop = (operationId: string, values: Partial<Stop> = {}) =>
  new InterventionController({
    agentOperationModel: new AgentOperationModel(db, ids.user),
    agentRuntimeService: { interruptOperation, loadGroupMemberBridge: async () => undefined },
    db,
    messageModel: new MessageModel(db, ids.user),
    userId: ids.user,
  } as never).stopPendingApproval({
    approvalResolutionRequestId: 'resolution',
    batchId: 'batch',
    operationId,
    toolMessageIds: [ids.tool, other],
    topicId: ids.topic,
    ...values,
  });

const taken = (status = SignalStatus.ACCEPTED) => create(SignalResponseSchema, { status });

beforeEach(() => {
  vi.clearAllMocks();
  go.signal.mockResolvedValue(taken());
});
afterAll(() => clean(db));

describe('stopping a turn on its cards', () => {
  it.each([
    { approvalResolutionRequestId: 'resolution' },
    { approvalResolutionRequestId: undefined },
  ])('leaves the cards of the previous engine before the turn hears of it: %j', async (values) => {
    await park(previous);
    await stop(previous, values);
    const expected = await cards();
    expect(interruptOperation).toHaveBeenCalledWith(previous);

    await park(turn);
    let atSignal: unknown;
    go.signal.mockImplementation(async (_init: SignalInit) => {
      atSignal = await cards();
      return taken();
    });
    expect(await stop(turn, values)).toEqual({
      operationId: turn,
      settledToolMessageIds: [ids.tool, other],
      success: true,
    });
    expect(atSignal).toEqual(expected);
    expect(expected[0]).toMatchObject({ content: expect.stringContaining('aborted') });
    expect(go.signal).toHaveBeenCalledTimes(1);
    expect(go.signal.mock.calls[0][0]).toMatchObject({ kind: { case: 'stop' }, turnId: turn });
    // Go ends the turn, and the operation with it.
    expect(interruptOperation).toHaveBeenCalledTimes(1);
    const [operation] = await db.select().from(agentOperations);
    expect(operation.status).toBe('waiting_for_human');
  });

  it.each<[string, Partial<Stop>, (() => Promise<unknown>)?]>([
    ['a part of the batch', { toolMessageIds: [ids.tool] }],
    ['another batch', { batchId: 'other' }],
    ['another topic', { topicId: 'other' }],
    ['a message that is no call', { toolMessageIds: [ids.assistant] }],
    ['a message nobody has', { toolMessageIds: ['missing'] }],
    ['a card that was decided', {}, () => mark({ status: 'approved' }, other)],
    [
      'a turn that ended',
      {},
      () => db.update(agentOperations).set({ status: 'interrupted' }) as Promise<unknown>,
    ],
    [
      'a turn that goes on',
      {},
      () => db.update(agentOperations).set({ status: 'running' }) as Promise<unknown>,
    ],
  ])('refuses %s as the previous engine does', async (_name, values, change) => {
    const refuse = async (operationId: string) => {
      await park(operationId);
      await change?.();
      const before = await cards();
      const error = await stop(operationId, values).catch((reason) => reason);
      expect(await cards()).toEqual(before);
      return { message: error.message, name: error.name, reason: error.reason };
    };
    const expected = await refuse(previous);
    expect(await refuse(turn)).toEqual(expected);
    expect(expected.name).toMatch(/Error$/);
    expect(go.signal).not.toHaveBeenCalled();
  });

  it('can be repeated until the turn has heard', async () => {
    await park(turn);
    go.signal.mockRejectedValueOnce(new Error('connection lost'));
    await expect(stop(turn)).rejects.toThrow('connection lost');
    const after = await cards();
    await stop(turn);
    expect(await cards()).toEqual(after);
    const [first, second] = go.signal.mock.calls.map(([init]) => init.signalId);
    expect(first).toBe(second);
  });

  describe('through the review ledger', () => {
    const claimed = {
      claimId: 'claim',
      ownerUserId: ids.user,
      resolutionRequestId: 'resolution',
      runtimeAction: {
        batchId: 'batch',
        operationId: turn,
        terminalStatus: 'stopped',
        toolMessageIds: [ids.tool, other],
        topicId: ids.topic,
        type: 'stop',
      },
      state: 'claimed',
    } as never;
    const services = { db, signal: go.signal, store: memoryStore() };

    it('closes the cards of a visitor too', async () => {
      await park(turn, 'visitor');
      await dispatchTurnResolution(services, claimed, { actorId: 'visitor', visitor: true });
      expect(await cards()).toMatchObject([
        { resolutionRequestId: 'resolution', status: 'aborted' },
        { resolutionRequestId: 'resolution', status: 'aborted' },
      ]);
      expect(review.onAgentInterventionResolutionPublished).toHaveBeenCalledWith(
        expect.objectContaining({ actorUserId: 'visitor', status: 'stopped' }),
      );
    });

    it('gives the claim back when the stop is refused', async () => {
      await park(turn);
      await mark({ batchId: 'newer' });
      await expect(
        dispatchTurnResolution(services, claimed, { actorId: ids.user, visitor: false }),
      ).rejects.toMatchObject({ reason: 'not_in_batch' });
      expect(review.rollbackAgentInterventionResolution).toHaveBeenCalledWith(
        expect.objectContaining({ claimId: 'claim' }),
      );
      expect(go.signal).not.toHaveBeenCalled();
    });
  });
});
