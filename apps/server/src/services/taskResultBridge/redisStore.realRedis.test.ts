// @vitest-environment node
import Redis from 'ioredis';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskResultCallbackRedisStore } from './redisStore';

/**
 * Runs the receipt Lua scripts, which the mocked suite cannot. Skipped unless
 * `TASK_CALLBACK_REAL_REDIS_URL` points at a disposable Redis (database 15 is flushed).
 *
 *   redis-server --port 6391 --save '' --daemonize yes
 *   TASK_CALLBACK_REAL_REDIS_URL=redis://127.0.0.1:6391 vitest run apps/server/src/services/taskResultBridge/redisStore.realRedis.test.ts
 */
const url = process.env.TASK_CALLBACK_REAL_REDIS_URL;

const TIMEOUT_MS = 35 * 60_000;

describe.skipIf(!url)('TaskResultCallbackRedisStore on a real Redis', () => {
  const redis = url ? new Redis(url, { db: 15 }) : (undefined as unknown as Redis);
  const receiptKey = 'task-result-callback:receipt:op-1';
  let now: number;
  let store: TaskResultCallbackRedisStore;

  const createPending = (operationId: string) =>
    store.createPending({
      agentId: 'agent-1',
      callbackMessageId: `message-${operationId}`,
      operationId,
      taskId: 'task-1',
    });

  /** One watchdog sweep after the creator run outlived its timeout. */
  const sweepAfterTimeout = async () => {
    now += TIMEOUT_MS + 1000;
    await store.resetStaleProcessing();
    return (await store.claimPending()).map((receipt) => receipt.id);
  };

  beforeEach(async () => {
    await redis.flushdb();
    now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    store = new TaskResultCallbackRedisStore('user-1', 'topic-1', undefined, redis);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await redis?.quit();
  });

  it('stops rerunning the creator when its delivery never settles', async () => {
    await createPending('op-1');

    let runs = (await store.claimPending()).length;
    for (let sweep = 0; sweep < 8; sweep += 1) runs += (await sweepAfterTimeout()).length;

    expect(runs).toBe(3);
    expect(await redis.hget(receiptKey, 'status')).toBe('abandoned');
    expect(await redis.zcard('task-result-callback:recovery')).toBe(0);
  });

  it('keeps a newer result going when an older one is abandoned', async () => {
    await createPending('op-1');
    await store.claimPending();
    await sweepAfterTimeout();
    await sweepAfterTimeout();
    await createPending('op-2');

    expect(await sweepAfterTimeout()).toEqual(['op-2']);
  });

  it('leaves a run that is still inside its timeout alone', async () => {
    await createPending('op-1');
    await store.claimPending();
    now += TIMEOUT_MS - 1000;

    await store.resetStaleProcessing();

    expect(await store.claimPending()).toEqual([]);
    expect(await redis.hget(receiptKey, 'status')).toBe('processing');
  });

  it('settles an abandoned receipt when its webhook gets through after all', async () => {
    await createPending('op-1');
    await store.claimPending();
    for (let sweep = 0; sweep < 3; sweep += 1) await sweepAfterTimeout();

    expect(await store.areDelivered(['op-1'])).toBe(false);
    await store.settle(['op-1']);
    expect(await store.areDelivered(['op-1'])).toBe(true);
  });

  it('drops an expired receipt instead of recreating it without a TTL', async () => {
    await createPending('op-1');
    await store.claimPending();
    await redis.del(receiptKey);

    expect(await sweepAfterTimeout()).toEqual([]);
    expect(await redis.exists(receiptKey)).toBe(0);
  });
});
