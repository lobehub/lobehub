// @vitest-environment node
import {
  agentInterventions,
  agentOperations,
  messagePlugins,
  messages,
  topics,
  users,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AbandonOperationService } from '../AbandonOperationService';
import { abortOperationCards, ENDED_RUN_TOOL_CONTENT } from '../abortOperationCards';

const db = await getTestDB();
const userId = 'abort-cards-user';
const topicId = 'tpc_abort_cards';
const operationId = 'op_abandoned';
const batchId = `${operationId}:0:msg_assistant:cc-permission-1`;

const seedCard = async (id: string, intervention: Record<string, unknown>) => {
  await db.insert(messages).values({ content: '', id, role: 'tool', topicId, userId });
  await db.insert(messagePlugins).values({
    apiName: 'askUserQuestion',
    id,
    identifier: 'claude-code',
    intervention,
    toolCallId: `call_${id}`,
    userId,
  } as never);
};

const card = async (id: string) => {
  const [row] = await db
    .select({ content: messages.content, intervention: messagePlugins.intervention })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(eq(messages.id, id));
  return row;
};

describe('abortOperationCards (real database)', () => {
  beforeEach(async () => {
    await db.delete(agentOperations);
    await db.delete(users);
    await db.insert(users).values({ id: userId });
    await db.insert(topics).values({ id: topicId, userId } as never);
    await db
      .insert(agentOperations)
      .values({ id: operationId, status: 'running', topicId, userId } as never);
  });

  it("withdraws the abandoned run's pending card and ends its v2 batch", async () => {
    await seedCard('msg_card', { batchId, itemIndex: 0, operationId, status: 'pending' });
    await db.insert(agentInterventions).values({
      activityKey: 'activity',
      allowedActions: [],
      batchId,
      deadline: new Date('9999-12-31T23:59:59.999Z'),
      interactionKind: 'permission',
      itemCount: 1,
      itemIndex: 0,
      operationId,
      requestRevisionHash: 'a'.repeat(64),
      reviewContext: {},
      reviewTokenHash: 'b'.repeat(64),
      sanitizedRequest: {},
      source: 'runtime',
      stepIndex: 0,
      surface: 'form',
      systemActionEligibility: 'none',
      toolCallId: 'call_msg_card',
      toolMessageId: 'msg_card',
      userId,
    } as never);

    const withdrawn = await abortOperationCards(db, { operationId, topicId, userId });

    expect(withdrawn).toBe(1);
    expect(await card('msg_card')).toEqual({
      content: ENDED_RUN_TOOL_CONTENT,
      // Identity is kept so clients still match the row to the card they show.
      intervention: expect.objectContaining({
        batchId,
        operationId,
        rejectedReason: 'session_ended',
        status: 'aborted',
      }),
    });
    const [v2] = await db
      .select({ status: agentInterventions.status })
      .from(agentInterventions)
      .where(eq(agentInterventions.operationId, operationId));
    expect(v2.status).toBe('session_ended');
  });

  it("leaves another run's card and an answered card alone", async () => {
    await seedCard('msg_other_run', { operationId: 'op_live', status: 'pending' });
    await seedCard('msg_answered', { operationId, status: 'approved' });

    const withdrawn = await abortOperationCards(db, { operationId, topicId, userId });

    expect(withdrawn).toBe(0);
    expect((await card('msg_other_run')).intervention).toMatchObject({ status: 'pending' });
    expect((await card('msg_answered')).intervention).toMatchObject({ status: 'approved' });
  });

  it('runs when the watchdog abandons a device run that was waiting on its card', async () => {
    await seedCard('msg_card', { batchId, itemIndex: 0, operationId, status: 'pending' });
    // A hetero / device run keeps no coordinator state: the no-state path settles it.
    const coordinator = new Proxy({}, { get: () => vi.fn().mockResolvedValue(null) });

    const result = await new AbandonOperationService(db, {
      coordinator: coordinator as never,
      snapshotStore: null,
    }).finalizeAbandoned(operationId, 'inactivity_watchdog');

    expect(result.abandoned).toBe(true);
    expect((await card('msg_card')).intervention).toMatchObject({
      rejectedReason: 'session_ended',
      status: 'aborted',
    });
  });
});
