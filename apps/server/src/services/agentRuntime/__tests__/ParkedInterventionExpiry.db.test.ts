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

import { GroupMemberAnchorNotFoundError } from '../AgentRuntimeService/groupMember';
import {
  EXPIRED_TOOL_CONTENT,
  PARKED_INTERVENTION_TTL_MS,
  ParkedInterventionExpiry,
} from '../ParkedInterventionExpiry';

const runtime = vi.hoisted(() => ({
  completeGroupActionMember: vi.fn(),
  loadGroupMemberBridge: vi.fn(),
}));

const endRunMeter = vi.hoisted(() => vi.fn());
vi.mock('../runMeterReport', () => ({ endRunMeter }));

vi.mock('../AgentRuntimeService', () => ({
  // A class, so `new` works under every Vitest version (an arrow mock is not constructible).
  AgentRuntimeService: class {
    constructor() {
      return runtime;
    }
  },
}));

const db = await getTestDB();
const userId = 'parked-expiry-user';
const topicId = 'tpc_parked';
const operationId = 'op_parked';
const cardId = 'msg_card';
const batchId = `${operationId}:1:msg_assistant`;

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60_000);

/**
 * One run parked on an `askUserQuestion` card, shaped like the production row
 * from T-14854: pending card, `waiting_for_human` operation, `waitingForHuman`
 * topic without a running-operation marker, and a Cloud v2 intervention row
 * with no deadline.
 */
const seedParkedRun = async ({
  metadata,
  parkedAt = hoursAgo(25),
  runningOperation,
  senderId,
}: {
  metadata?: Record<string, unknown>;
  parkedAt?: Date;
  runningOperation?: boolean;
  /** Who asked, when it is not the owner: an agent-share visitor or a workspace member. */
  senderId?: string;
} = {}) => {
  await db.insert(topics).values({
    id: topicId,
    senderId,
    metadata: runningOperation
      ? { runningOperation: { assistantMessageId: 'msg_assistant', operationId } }
      : {},
    status: 'waitingForHuman',
    userId,
  } as never);
  await db.insert(agentOperations).values({
    createdAt: parkedAt,
    id: operationId,
    metadata,
    status: 'waiting_for_human',
    topicId,
    updatedAt: parkedAt,
    userId,
  });
  await db.insert(messages).values({
    content: '',
    id: cardId,
    role: 'tool',
    topicId,
    userId,
  });
  await db.insert(messagePlugins).values({
    apiName: 'askUserQuestion',
    id: cardId,
    identifier: 'lobe-user-interaction',
    intervention: { batchId, itemIndex: 0, operationId, status: 'pending', stepIndex: 1 },
    toolCallId: 'call_1',
    userId,
  } as never);
  await db.insert(agentInterventions).values({
    activityKey: 'activity',
    allowedActions: [],
    batchId,
    deadline: new Date('9999-12-31T23:59:59.999Z'),
    interactionKind: 'question',
    itemCount: 1,
    itemIndex: 0,
    operationId,
    requestRevisionHash: 'a'.repeat(64),
    reviewContext: {},
    reviewTokenHash: 'b'.repeat(64),
    sanitizedRequest: {},
    source: 'runtime',
    stepIndex: 1,
    surface: 'form',
    systemActionEligibility: 'none',
    toolCallId: 'call_1',
    toolMessageId: cardId,
    userId,
  } as never);
};

const snapshot = async () => {
  const [card] = await db
    .select({ content: messages.content, intervention: messagePlugins.intervention })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(eq(messages.id, cardId));
  const [operation] = await db
    .select({
      completedAt: agentOperations.completedAt,
      completionReason: agentOperations.completionReason,
      status: agentOperations.status,
    })
    .from(agentOperations)
    .where(eq(agentOperations.id, operationId));
  const [topic] = await db
    .select({ metadata: topics.metadata, status: topics.status })
    .from(topics)
    .where(eq(topics.id, topicId));
  const [v2] = await db
    .select({ status: agentInterventions.status })
    .from(agentInterventions)
    .where(eq(agentInterventions.operationId, operationId));
  return { card, operation, topic, v2 };
};

describe('ParkedInterventionExpiry (real database)', () => {
  beforeEach(async () => {
    // Operations do not cascade from their user.
    await db.delete(agentOperations);
    await db.delete(users);
    await db.insert(users).values({ id: userId });
    vi.clearAllMocks();
  });

  it('ends a run parked past the TTL the way Stop does', async () => {
    await seedParkedRun();

    const result = await new ParkedInterventionExpiry(db).sweep();

    expect(result).toEqual({ answered: 0, examined: 1, expired: 1, failed: 0 });
    const after = await snapshot();
    expect(after.card).toEqual({
      content: EXPIRED_TOOL_CONTENT,
      // Identity is kept so clients still match the row to their pending card.
      intervention: expect.objectContaining({ batchId, operationId, status: 'aborted' }),
    });
    expect(after.operation).toMatchObject({
      completionReason: 'interrupted',
      status: 'interrupted',
    });
    expect(after.operation.completedAt).toBeInstanceOf(Date);
    expect(after.topic.status).toBe('active');
    expect(after.v2.status).toBe('session_ended');
    // Its time is closed as lost at its last signal so an un-transitioned
    // working meter never bills the 24h parked TTL as working hours.
    expect(endRunMeter).toHaveBeenCalledWith({
      lost: true,
      operationId,
      reason: 'interrupted',
      userId,
    });
  });

  it('clears the topic running-operation marker that names the run', async () => {
    await seedParkedRun({ runningOperation: true });

    await new ParkedInterventionExpiry(db).sweep();

    const { topic } = await snapshot();
    expect(topic.status).toBe('active');
    expect(topic.metadata?.runningOperation).toBeNull();
  });

  it('leaves a run parked for less than the TTL alone', async () => {
    await seedParkedRun({ parkedAt: hoursAgo(23) });

    const result = await new ParkedInterventionExpiry(db).sweep();

    expect(result.examined).toBe(0);
    const after = await snapshot();
    expect(after.card.intervention?.status).toBe('pending');
    expect(after.operation.status).toBe('waiting_for_human');
    expect(after.topic.status).toBe('waitingForHuman');
  });

  it('leaves a run alone while a v2 answer is in flight', async () => {
    await seedParkedRun();
    await db
      .update(agentInterventions)
      .set({ status: 'resolving' })
      .where(eq(agentInterventions.operationId, operationId));

    const result = await new ParkedInterventionExpiry(db).sweep();

    expect(result).toMatchObject({ answered: 1, expired: 0 });
    const after = await snapshot();
    expect(after.card.intervention?.status).toBe('pending');
    expect(after.operation.status).toBe('waiting_for_human');
    expect(endRunMeter).not.toHaveBeenCalled();
  });

  it('does not hand the topic back while a newer run owns it', async () => {
    await seedParkedRun();
    await db.insert(agentOperations).values({
      createdAt: hoursAgo(1),
      id: 'op_newer',
      status: 'running',
      topicId,
      userId,
    });

    await new ParkedInterventionExpiry(db).sweep();

    const after = await snapshot();
    expect(after.operation.status).toBe('interrupted');
    expect(after.card.intervention?.status).toBe('aborted');
    expect(after.topic.status).toBe('waitingForHuman');
  });

  it('does not hand the topic back while an older live run still owns it', async () => {
    await seedParkedRun();
    await db.insert(agentOperations).values({
      createdAt: hoursAgo(30),
      id: 'op_root',
      status: 'waiting_for_async_tool',
      topicId,
      userId,
    });

    await new ParkedInterventionExpiry(db).sweep();

    const after = await snapshot();
    expect(after.operation.status).toBe('interrupted');
    expect(after.topic.status).toBe('waitingForHuman');
  });

  it('reports an expired group member to its supervisor as interrupted', async () => {
    const bridge = { groupToolMessageId: 'msg_group_tool', parentOperationId: 'op_supervisor' };
    await seedParkedRun({ metadata: { groupMemberBridge: bridge } });
    runtime.loadGroupMemberBridge.mockResolvedValue({ agentId: 'agt_member', bridge });

    const result = await new ParkedInterventionExpiry(db).sweep();

    expect(result.expired).toBe(1);
    expect(runtime.loadGroupMemberBridge).toHaveBeenCalledWith(operationId);
    expect(runtime.completeGroupActionMember).toHaveBeenCalledWith({
      ...bridge,
      operationId,
      reason: 'interrupted',
    });
  });

  it('keeps a group member parked when its supervisor report fails, and retries it', async () => {
    const bridge = { groupToolMessageId: 'msg_group_tool', parentOperationId: 'op_supervisor' };
    await seedParkedRun({ metadata: { groupMemberBridge: bridge } });
    runtime.loadGroupMemberBridge.mockResolvedValue({ agentId: 'agt_member', bridge });
    runtime.completeGroupActionMember.mockRejectedValueOnce(new Error('queue down'));

    const first = await new ParkedInterventionExpiry(db).sweep();

    expect(first).toMatchObject({ expired: 0, failed: 1 });
    expect((await snapshot()).operation.status).toBe('waiting_for_human');

    const second = await new ParkedInterventionExpiry(db).sweep();

    expect(second.expired).toBe(1);
    expect(runtime.completeGroupActionMember).toHaveBeenCalledTimes(2);
    expect((await snapshot()).operation.status).toBe('interrupted');
  });

  it('ends a group member whose supervisor message is gone instead of retrying it every tick', async () => {
    const bridge = { groupToolMessageId: 'msg_group_tool', parentOperationId: 'op_supervisor' };
    await seedParkedRun({ metadata: { groupMemberBridge: bridge } });
    runtime.loadGroupMemberBridge.mockResolvedValue({ agentId: 'agt_member', bridge });
    runtime.completeGroupActionMember.mockRejectedValueOnce(
      new GroupMemberAnchorNotFoundError('msg_group_tool', 'op_supervisor'),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await new ParkedInterventionExpiry(db).sweep();

    expect(result).toMatchObject({ expired: 1, failed: 0 });
    expect((await snapshot()).operation.status).toBe('interrupted');
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('ending the run without reporting to its supervisor'),
      operationId,
      expect.stringContaining('msg_group_tool'),
    );
  });

  it('does not touch the group bridge for a run that is not a member', async () => {
    await seedParkedRun();

    await new ParkedInterventionExpiry(db).sweep();

    expect(runtime.loadGroupMemberBridge).not.toHaveBeenCalled();
  });

  it('leaves a run alone while an answer has no continuation yet', async () => {
    const bridge = { groupToolMessageId: 'msg_group_tool', parentOperationId: 'op_supervisor' };
    await seedParkedRun({ metadata: { groupMemberBridge: bridge } });
    // The answer claimed the card; its continuation is not created yet.
    await db
      .update(messagePlugins)
      .set({ intervention: { batchId, operationId, status: 'approved' } } as never)
      .where(eq(messagePlugins.id, cardId));

    const result = await new ParkedInterventionExpiry(db).sweep();

    expect(result).toMatchObject({ answered: 1, expired: 0 });
    expect((await snapshot()).operation.status).toBe('waiting_for_human');
    expect(runtime.loadGroupMemberBridge).not.toHaveBeenCalled();
  });

  it('retires an answered run whose continuation exists, leaving the member to it', async () => {
    const bridge = { groupToolMessageId: 'msg_group_tool', parentOperationId: 'op_supervisor' };
    await seedParkedRun({ metadata: { groupMemberBridge: bridge } });
    await db
      .update(messagePlugins)
      .set({ intervention: { batchId, operationId, status: 'approved' } } as never)
      .where(eq(messagePlugins.id, cardId));
    await db.insert(agentOperations).values({
      createdAt: hoursAgo(24.5),
      id: 'op_continuation',
      status: 'done',
      topicId,
      userId,
    });

    const result = await new ParkedInterventionExpiry(db).sweep();

    expect(result.expired).toBe(1);
    const after = await snapshot();
    expect(after.card.intervention?.status).toBe('approved');
    expect(after.operation.status).toBe('interrupted');
    expect(runtime.loadGroupMemberBridge).not.toHaveBeenCalled();
  });

  it('ends a run on a topic asked by someone other than the owner', async () => {
    // Share-visitor and personal-agent-in-workspace runs keep their rows under
    // the owner with the asker in `sender_id`, which the default scope hides.
    await seedParkedRun({ runningOperation: true, senderId: 'visitor-or-member' });

    const result = await new ParkedInterventionExpiry(db).sweep();

    expect(result).toEqual({ answered: 0, examined: 1, expired: 1, failed: 0 });
    const after = await snapshot();
    expect(after.card).toEqual({
      content: EXPIRED_TOOL_CONTENT,
      intervention: expect.objectContaining({ status: 'aborted' }),
    });
    expect(after.operation.status).toBe('interrupted');
    expect(after.topic.status).toBe('active');
    expect(after.topic.metadata?.runningOperation).toBeNull();
  });

  it('ends a run whose card cannot be found instead of retrying it every tick', async () => {
    await seedParkedRun();
    // The card row is outside the run owner's scope, so the write-back can
    // never find it.
    const otherUserId = 'parked-expiry-other-user';
    await db.insert(users).values({ id: otherUserId });
    await db
      .update(messagePlugins)
      .set({ userId: otherUserId })
      .where(eq(messagePlugins.id, cardId));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await new ParkedInterventionExpiry(db).sweep();

    expect(result).toEqual({ answered: 0, examined: 1, expired: 1, failed: 0 });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('ending the run without updating its cards'),
      operationId,
      `Plugin not found: ${cardId}`,
    );
    const after = await snapshot();
    expect(after.card.intervention?.status).toBe('pending');
    expect(after.operation.status).toBe('interrupted');
    expect(after.topic.status).toBe('active');
    expect(after.v2.status).toBe('session_ended');

    // Nothing is left for the next tick.
    expect((await new ParkedInterventionExpiry(db).sweep()).examined).toBe(0);
    warn.mockRestore();
  });

  it('ends a run on a trashed topic and expires its cards for a later restore', async () => {
    // The write-back's scope hides a trashed topic's messages, so trying it
    // would only fail with `Message not found` on every tick.
    await seedParkedRun();
    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await new ParkedInterventionExpiry(db).sweep();

    expect(result).toEqual({ answered: 0, examined: 1, expired: 1, failed: 0 });
    expect(warn).not.toHaveBeenCalled();
    const after = await snapshot();
    // Restoring the topic shows the card expired, not pending on an ended run.
    expect(after.card).toEqual({
      content: EXPIRED_TOOL_CONTENT,
      intervention: expect.objectContaining({ batchId, operationId, status: 'aborted' }),
    });
    expect(after.operation.status).toBe('interrupted');
    expect(after.v2.status).toBe('session_ended');
    expect((await new ParkedInterventionExpiry(db).sweep()).examined).toBe(0);
    warn.mockRestore();
  });

  it("expires a trashed card alongside the run's live cards", async () => {
    await seedParkedRun();
    await db.update(messages).set({ isDeleted: true }).where(eq(messages.id, cardId));
    const liveCardId = 'msg_card_live';
    await db.insert(messages).values({
      content: '',
      id: liveCardId,
      role: 'tool',
      topicId,
      userId,
    });
    await db.insert(messagePlugins).values({
      apiName: 'askUserQuestion',
      id: liveCardId,
      identifier: 'lobe-user-interaction',
      intervention: { batchId, itemIndex: 1, operationId, status: 'pending', stepIndex: 1 },
      toolCallId: 'call_2',
      userId,
    } as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await new ParkedInterventionExpiry(db).sweep();

    expect(result).toEqual({ answered: 0, examined: 1, expired: 1, failed: 0 });
    expect(warn).not.toHaveBeenCalled();
    const [live] = await db
      .select({ content: messages.content, intervention: messagePlugins.intervention })
      .from(messages)
      .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
      .where(eq(messages.id, liveCardId));
    expect(live).toEqual({
      content: EXPIRED_TOOL_CONTENT,
      intervention: expect.objectContaining({ status: 'aborted' }),
    });
    const after = await snapshot();
    expect(after.card).toEqual({
      content: EXPIRED_TOOL_CONTENT,
      intervention: expect.objectContaining({ batchId, operationId, status: 'aborted' }),
    });
    expect(after.operation.status).toBe('interrupted');
    warn.mockRestore();
  });

  it('honours a custom TTL', async () => {
    await seedParkedRun({ parkedAt: hoursAgo(2) });

    const result = await new ParkedInterventionExpiry(db).sweep({ ttlMs: 60 * 60_000 });

    expect(result.expired).toBe(1);
    expect(PARKED_INTERVENTION_TTL_MS).toBe(24 * 60 * 60_000);
  });
});
