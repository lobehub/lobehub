import { appEnv } from '@/envs/app';
import { QueueService } from '@/server/services/queue';
import { LocalQueueServiceImpl } from '@/server/services/queue/impls';
import { redisService } from '@/server/services/redis';

import type { AgentRunSlotOwner } from './runSlots';

/** Holder prefix of a direct topic queued for a concurrency slot. */
export const TOPIC_QUEUE_HOLDER_PREFIX = 'topic_queue:';

export const topicQueueSlotHolder = (topicId: string) => `${TOPIC_QUEUE_HOLDER_PREFIX}${topicId}`;

export const parseTopicQueueSlotHolder = (holderId: string): string | null =>
  holderId.startsWith(TOPIC_QUEUE_HOLDER_PREFIX)
    ? holderId.slice(TOPIC_QUEUE_HOLDER_PREFIX.length) || null
    : null;

/** How soon a queued direct topic re-checks for a slot when no release wakes it first. */
export const WAITING_RUN_SLOT_RECHECK_MS = 15_000;

export type RunSlotWakeHandler = (
  holderId: string,
  owner: AgentRunSlotOwner,
) => Promise<void> | void;

const wakeHandlers = new Set<RunSlotWakeHandler>();

/**
 * Registers an external wake handler invoked when a slot is freed and the
 * earliest Redis waiter is not a direct queued topic (e.g. a Channel job).
 */
export const registerRunSlotWakeHandler = (handler: RunSlotWakeHandler): (() => void) => {
  wakeHandlers.add(handler);
  return () => {
    wakeHandlers.delete(handler);
  };
};

const localWakeTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Collapse wakes for the same topic into a narrow window so a burst of slot
 * releases or overlapping retries never floods QStash with duplicate deliveries.
 */
const waitingSlotWakeDeduplicationId = (topicId: string, delay: number, now = Date.now()) => {
  const bucketMs = delay > 0 ? Math.min(delay, 60_000) : 2000;
  return `waiting-run-slot:${topicId}:${delay > 0 ? 'retry' : 'freed'}:${Math.floor((now + delay) / bucketMs)}`;
};

/**
 * Wakes the scheduled-topic dispatcher for a queued `waiting_run_slot` topic.
 * Omit `runAt` for an immediate wakeup triggered by a freed slot; pass `runAt`
 * for the periodic 15s fallback retry.
 */
export const wakeQueuedRunTopic = async (topicId: string, runAt?: string): Promise<void> => {
  const delay = runAt ? Math.max(1000, new Date(runAt).getTime() - Date.now()) : 0;
  const slotReleased = !runAt;
  const queue = new QueueService();
  const impl = queue.getImpl();

  if (impl instanceof LocalQueueServiceImpl) {
    const key = `${topicId}:${delay > 0 ? 'retry' : 'freed'}`;
    if (localWakeTimers.has(key)) return;
    const timer = setTimeout(async () => {
      localWakeTimers.delete(key);
      try {
        const { dispatchDueScheduledTopics } =
          await import('@/server/services/aiAgent/pipeline/scheduledTopicDispatch');
        await dispatchDueScheduledTopics({ slotReleased, topicId });
      } catch (error) {
        console.error('[runSlotWake] local dispatch failed', { error, topicId });
      }
    }, delay);
    (timer as { unref?: () => void }).unref?.();
    localWakeTimers.set(key, timer);
    return;
  }

  await queue.scheduleMessage({
    deduplicationId: waitingSlotWakeDeduplicationId(topicId, delay),
    ...(delay > 0 ? { delay } : {}),
    endpoint: new URL(
      '/api/workflows/task/scheduled-topic-dispatch',
      appEnv.INTERNAL_APP_URL || appEnv.APP_URL,
    ).toString(),
    operationId: topicId,
    payload: { slotReleased, topicId },
    retries: 3,
    stepIndex: 0,
  });
};

/**
 * Best effort: checks the earliest live waiter for `owner` after a slot is
 * released or parked and wakes it immediately instead of waiting for the next poll.
 */
export const notifyNextRunSlotWaiter = async (owner: AgentRunSlotOwner): Promise<void> => {
  const key = owner.workspaceId ? { workspaceId: owner.workspaceId } : owner.userId;
  try {
    const nextHolder = await redisService.agentRunSlots.peekNextWaiter(key);
    if (!nextHolder) return;

    const topicId = parseTopicQueueSlotHolder(nextHolder);
    if (topicId) {
      await wakeQueuedRunTopic(topicId);
      return;
    }

    for (const handler of wakeHandlers) {
      await Promise.resolve(handler(nextHolder, owner)).catch((error) => {
        console.error('[runSlotWake] external wake handler failed', { error, nextHolder });
      });
    }
  } catch (error) {
    console.error('[runSlotWake] failed to wake next waiter', { error, owner });
  }
};
