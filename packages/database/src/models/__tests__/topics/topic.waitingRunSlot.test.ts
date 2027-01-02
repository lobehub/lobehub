// @vitest-environment node
import type { ChatTopicMetadata, TopicScheduledRun } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { TopicModel } from '../../topic';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'topic-waiting-slot-user';
const otherUserId = 'topic-waiting-slot-other';

const model = new TopicModel(serverDB, userId);

const waitingRun = (claimId?: string): TopicScheduledRun =>
  ({
    claim: claimId
      ? {
          claimedAt: '2026-12-30T00:00:00.000Z',
          expiresAt: '2026-12-30T00:05:00.000Z',
          id: claimId,
        }
      : undefined,
    createdAt: '2026-12-30T00:00:00.000Z',
    kind: 'waiting_run_slot',
    runAt: '2026-12-30T00:00:00.000Z',
    scope: 'personal',
    updatedAt: '2026-12-30T00:00:00.000Z',
    userMessageId: 'queued-user-message',
  }) as TopicScheduledRun;

const insert = (
  id: string,
  metadata: ChatTopicMetadata,
  extra: { status?: 'active' | 'completed' | 'scheduled' | 'running' } = {},
) =>
  serverDB.insert(topics).values({
    id,
    metadata,
    status: extra.status ?? 'scheduled',
    userId,
  });

const readTopic = async (id: string) =>
  (await serverDB.select().from(topics).where(eq(topics.id, id)))[0];

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(async () => {
  await serverDB.delete(topics).where(eq(topics.userId, userId));
  await serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));
});

describe('TopicModel.cancelWaitingRunSlot', () => {
  it('cancels an unclaimed waiting run slot and clears the payload', async () => {
    await insert('crs-ok', { scheduledRun: waitingRun() });

    const result = await model.cancelWaitingRunSlot('crs-ok');

    expect(result).toMatchObject({ status: 'cancelled', userMessageId: 'queued-user-message' });
    expect((result as { metadata: ChatTopicMetadata }).metadata.scheduledRun).toBeNull();

    const topic = await readTopic('crs-ok');
    expect(topic?.status).toBe('active');
    expect(topic?.metadata?.scheduledRun).toBeNull();
  });

  it('leaves a missing topic, a non-scheduled topic, and another user’s topic unchanged', async () => {
    expect(await model.cancelWaitingRunSlot('crs-missing')).toEqual({ status: 'unchanged' });

    await insert('crs-active', { scheduledRun: waitingRun() }, { status: 'active' });
    expect(await model.cancelWaitingRunSlot('crs-active')).toEqual({ status: 'unchanged' });

    await insert('crs-other-kind', {
      scheduledRun: { ...waitingRun(), kind: 'delayed_start' } as unknown as TopicScheduledRun,
    });
    expect(await model.cancelWaitingRunSlot('crs-other-kind')).toEqual({ status: 'unchanged' });

    await insert('crs-foreign', { scheduledRun: waitingRun() });
    expect(await new TopicModel(serverDB, otherUserId).cancelWaitingRunSlot('crs-foreign')).toEqual(
      { status: 'unchanged' },
    );
  });

  it('reports busy while the topic runs or a dispatcher holds the claim', async () => {
    await insert('crs-running', { scheduledRun: waitingRun() }, { status: 'running' });
    expect(await model.cancelWaitingRunSlot('crs-running')).toEqual({ status: 'busy' });

    await insert('crs-claimed', { scheduledRun: waitingRun('dispatcher-1') });
    expect(await model.cancelWaitingRunSlot('crs-claimed')).toEqual({ status: 'busy' });

    const topic = await readTopic('crs-claimed');
    expect(topic?.status).toBe('scheduled');
    expect(topic?.metadata?.scheduledRun?.claim?.id).toBe('dispatcher-1');
  });
});

describe('TopicModel.finishWaitingRunSlot', () => {
  const finish = (
    id: string,
    claimId: string,
    result: { retryAt?: string; success: boolean },
  ) => TopicModel.finishWaitingRunSlot(serverDB, id, claimId, result);

  it('does nothing for a missing topic, a stale claim, or another kind of run', async () => {
    await finish('frs-missing', 'claim-1', { success: true });
    expect(await readTopic('frs-missing')).toBeUndefined();

    await insert('frs-stale', { scheduledRun: waitingRun('claim-1') });
    await finish('frs-stale', 'claim-2', { success: true });
    expect((await readTopic('frs-stale'))?.status).toBe('scheduled');

    await insert('frs-other', {
      scheduledRun: { ...waitingRun('claim-1'), kind: 'delayed_start' } as unknown as TopicScheduledRun,
    });
    await finish('frs-other', 'claim-1', { success: true });
    expect((await readTopic('frs-other'))?.status).toBe('scheduled');
  });

  it('starts the claimed main-spine run and clears the payload', async () => {
    await insert('frs-run', { scheduledRun: waitingRun('claim-1') });

    await finish('frs-run', 'claim-1', { success: true });

    const topic = await readTopic('frs-run');
    expect(topic?.status).toBe('running');
    expect(topic?.metadata?.scheduledRun).toBeNull();
  });

  it('returns a thread turn to the parent topic as active instead of running', async () => {
    await insert('frs-thread', {
      scheduledRun: { ...waitingRun('claim-1'), threadId: 'thread-1' } as TopicScheduledRun,
    });

    await finish('frs-thread', 'claim-1', { success: true });

    const topic = await readTopic('frs-thread');
    expect(topic?.status).toBe('active');
    expect(topic?.metadata?.scheduledRun).toBeNull();
  });

  it('re-parks the run for the retry time and keeps the topic scheduled', async () => {
    await insert('frs-retry', { scheduledRun: waitingRun('claim-1') });

    await finish('frs-retry', 'claim-1', { retryAt: '2026-12-30T01:00:00.000Z', success: false });

    const topic = await readTopic('frs-retry');
    expect(topic?.status).toBe('scheduled');
    expect(topic?.metadata?.scheduledRun).toMatchObject({ runAt: '2026-12-30T01:00:00.000Z' });
    expect(topic?.metadata?.scheduledRun?.claim).toBeFalsy();
  });

  it('settles a failed attempt back to active, and keeps an already live topic as it is', async () => {
    await insert('frs-failed', { scheduledRun: waitingRun('claim-1') });
    await finish('frs-failed', 'claim-1', { success: false });
    expect((await readTopic('frs-failed'))?.status).toBe('active');
    expect((await readTopic('frs-failed'))?.metadata?.scheduledRun).toBeNull();

    await insert('frs-live', { scheduledRun: waitingRun('claim-1') }, { status: 'active' });
    await finish('frs-live', 'claim-1', { success: true });
    expect((await readTopic('frs-live'))?.status).toBe('active');
    expect((await readTopic('frs-live'))?.metadata?.scheduledRun).toBeNull();
  });
});
