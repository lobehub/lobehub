// @vitest-environment node
import type IORedisClient from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { steerQueue as SteerQueue } from './steerQueue';

/**
 * Runs the steer queue's lease renewal and the heterogeneous delivery records
 * against a real Redis. Skipped unless `STEER_QUEUE_REAL_REDIS_URL` points at a
 * disposable instance:
 *
 *   docker run -d -p 127.0.0.1:6392:6379 redis:7-alpine
 *   STEER_QUEUE_REAL_REDIS_URL=redis://127.0.0.1:6392 vitest run apps/server/src/services/redis/steerQueue.realRedis.test.ts
 */
const url = process.env.STEER_QUEUE_REAL_REDIS_URL;

describe.skipIf(!url)('steerQueue lease renewal and hetero deliveries (real Redis)', () => {
  const prefix = `steer-queue-test-${Date.now()}`;
  const scope = { threadId: null, topicId: 'tpc-1', userId: 'user-1' };
  let queue: typeof SteerQueue;
  let raw: IORedisClient;

  beforeAll(async () => {
    vi.resetModules();
    process.env.REDIS_URL = url;
    process.env.REDIS_PREFIX = prefix;
    queue = (await import('./steerQueue')).steerQueue;
    const { default: IORedis } = await import('ioredis');
    raw = new IORedis(url!);
  });

  afterAll(async () => {
    const keys = await raw.keys(`${prefix}:*`);
    if (keys.length > 0) await raw.del(...keys);
    raw.disconnect();
  });

  const drainedKey = `${prefix}:agentSteer:follow_ups_drained:v1:user-1:tpc-1:main`;
  const expiryOf = async (drainId: string) => {
    const batch = await raw.hget(drainedKey, drainId);
    return Number(batch!.split(String.fromCharCode(30))[0]);
  };

  it('extends a drained batch lease without touching its entries', async () => {
    await queue.append(scope, { createdAt: 1, id: 'e1' }, 'op-1');
    const drained = await queue.drain(scope, 'op-1', [], 'drain-1');
    expect(drained.map((entry) => entry.id)).toEqual(['e1']);

    const before = await expiryOf('drain-1');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await queue.renew(scope, 'drain-1')).toBe(true);
    expect(await expiryOf('drain-1')).toBeGreaterThan(before);

    // Still the same batch: settling it acknowledges the entry.
    await queue.settle(scope, 'drain-1');
    expect(await raw.hget(drainedKey, 'drain-1')).toBeNull();
    expect(await queue.renew(scope, 'drain-1')).toBe(false);
  });

  it('puts entries a run gave back first, each of them once', async () => {
    const back = { threadId: null, topicId: 'tpc-back', userId: 'user-1' };
    const entry = (id: string) => ({ createdAt: 1, id });
    const waiting = async () => (await queue.list(back)).map(({ id }) => id);
    // Taken by another run before, on its way to one, and still waiting.
    await queue.append(back, entry('taken'), 'op-0');
    await queue.drain(back, 'op-0', [], 'drain-taken');
    await queue.settle(back, 'drain-taken');
    await queue.append(back, entry('moving'), 'op-0');
    await queue.drain(back, 'op-0', [], 'drain-moving');
    await queue.append(back, entry('typed'), 'op-1');

    const given = ['s1', 'taken', 'moving', 's2', 'typed'].map(entry);
    await queue.prepend(back, given, 'op-1');
    expect(await waiting()).toEqual(['s1', 's2', 'typed']);
    await queue.prepend(back, given, 'op-1');
    expect(await waiting()).toEqual(['s1', 's2', 'typed']);
    // They wait behind the run that gave them back.
    expect((await queue.drain(back, 'op-1', [], 'next')).map(({ id }) => id)).toEqual([
      's1',
      's2',
      'typed',
    ]);
    await queue.prepend(back, given, 'op-1');
    expect(await waiting()).toEqual([]);
  });

  it('keeps delivery records per run until they are removed', async () => {
    await queue.putHeteroDelivery('op-1', 'msg-1', { drainId: 'd1', entryId: 'e1' });
    await queue.putHeteroDelivery('op-1', 'msg-2', { drainId: 'd2', entryId: 'e2' });

    expect(await queue.listHeteroDeliveries('op-1')).toEqual({
      'msg-1': { drainId: 'd1', entryId: 'e1' },
      'msg-2': { drainId: 'd2', entryId: 'e2' },
    });
    expect(await raw.ttl(`${prefix}:agentSteer:hetero_deliveries:v1:op-1`)).toBeGreaterThan(0);

    await queue.removeHeteroDelivery('op-1', 'msg-1');
    expect(Object.keys(await queue.listHeteroDeliveries('op-1'))).toEqual(['msg-2']);
    expect(await queue.listHeteroDeliveries('op-other')).toEqual({});
  });
});

describe.skipIf(!url)('steerQueue join-only entries (real Redis)', () => {
  const prefix = `steer-queue-join-only-test-${Date.now()}`;
  const scope = { threadId: null, topicId: 'tpc-1', userId: 'user-1' };
  let queue: typeof SteerQueue;
  let raw: IORedisClient;

  beforeAll(async () => {
    vi.resetModules();
    process.env.REDIS_URL = url;
    process.env.REDIS_PREFIX = prefix;
    queue = (await import('./steerQueue')).steerQueue;
    const { default: IORedis } = await import('ioredis');
    raw = new IORedis(url!);
  });

  afterEach(async () => {
    const keys = await raw.keys(`${prefix}:*`);
    if (keys.length > 0) await raw.del(...keys);
  });

  afterAll(() => {
    raw.disconnect();
  });

  const steer = { createdAt: 1, id: 'steer', joinOnly: true as const };
  const typed = { createdAt: 2, id: 'typed' };
  const ids = async () => (await queue.list(scope)).map((entry) => entry.id);

  it('is taken only by its own run’s read, never by the hand-back or another run', async () => {
    await queue.append(scope, steer, 'op-1');
    await queue.append(scope, typed, 'op-1');

    expect(await queue.boundOperations(scope)).toEqual({ operationIds: ['op-1'], total: 2 });
    expect(await queue.drain(scope, 'op-1', [], 'hand-back', { joinOnly: false })).toEqual([typed]);
    expect(await queue.drain(scope, 'op-2', ['op-1'], 'successor')).toEqual([]);
    expect(await ids()).toEqual(['steer']);
    expect(await queue.drain(scope, 'op-1', [], 'inject')).toEqual([steer]);
  });

  it('stays held by its run when returned, until its writer takes it out', async () => {
    await queue.append(scope, steer, 'op-1');
    await queue.drain(scope, 'op-1', [], 'inject');
    await queue.settle(scope, 'inject', ['steer']);

    expect(await queue.length(scope, 'op-2')).toBe(0);
    expect(await queue.length(scope, 'op-1')).toBe(1);
    expect(await queue.drain(scope, 'op-2', ['op-1'], 'orphans')).toEqual([]);
    expect(await queue.snapshot(scope)).toEqual({ delivering: [], waiting: [steer] });
    expect(await queue.remove(scope, 'steer')).toBe(true);
    expect(await ids()).toEqual([]);
  });

  it('counts a lapsed batch’s join-only entry only for the run that holds it', async () => {
    await queue.append(scope, steer, 'op-1');
    await queue.append(scope, typed, 'op-1');
    await queue.drain(scope, 'op-1', [], 'inject');
    const drainedKey = `${prefix}:agentSteer:follow_ups_drained:v1:user-1:tpc-1:main`;
    const batch = (await raw.hget(drainedKey, 'inject'))!;
    const sep = String.fromCharCode(30);
    await raw.hset(drainedKey, 'inject', `0${batch.slice(batch.indexOf(sep))}`);

    // The ordinary entry goes back unbound (anyone's); the join-only one only op-1's.
    expect(await queue.length(scope, 'op-2')).toBe(1);
    expect(await queue.length(scope, 'op-1')).toBe(2);
    expect(await queue.drain(scope, 'op-2', [], 'next')).toEqual([typed]);
    expect(await ids()).toEqual(['steer']);
  });

  it('peeks at what each run would take, a lapsed batch first, in drain order', async () => {
    const later = { createdAt: 3, id: 'later' };
    const other = { createdAt: 4, id: 'other' };
    await queue.append(scope, steer, 'op-1');
    await queue.append(scope, typed, 'op-1');
    await queue.drain(scope, 'op-1', [], 'inject');
    await queue.append(scope, later, 'op-1');
    await queue.append(scope, other, 'op-2');

    // The batch is still leased: on its way into op-1, so not the next to take.
    expect(await queue.peek(scope, 'op-1')).toEqual([later]);
    expect(await queue.peek(scope, 'op-2')).toEqual([other]);

    const drainedKey = `${prefix}:agentSteer:follow_ups_drained:v1:user-1:tpc-1:main`;
    const batch = (await raw.hget(drainedKey, 'inject'))!;
    const sep = String.fromCharCode(30);
    await raw.hset(drainedKey, 'inject', `0${batch.slice(batch.indexOf(sep))}`);

    // Lapsed: the ordinary entry is anyone's, the join-only one only op-1's.
    expect(await queue.peek(scope, 'op-2')).toEqual([typed, other]);
    const peeked = await queue.peek(scope, 'op-1');
    expect(peeked).toEqual([steer, typed, later]);
    // Read only: nothing moved, and the drain takes them in the order peeked.
    expect(await queue.drain(scope, 'op-1', [], 'next')).toEqual(peeked);
  });

  it('goes back held when its batch is settled with the rest returned unbound', async () => {
    await queue.append(scope, steer, 'op-1');
    await queue.append(scope, typed, 'op-1');
    await queue.drain(scope, 'op-1', [], 'inject');
    await queue.settle(scope, 'inject', ['steer', 'typed']);

    // The ordinary follow-up is anyone's now; the join-only one is still op-1's.
    expect(await queue.drain(scope, 'op-2', [], 'next')).toEqual([typed]);
    expect(await ids()).toEqual(['steer']);
  });
});
