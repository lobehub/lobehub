// @vitest-environment node
import type IORedisClient from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { topicSummaryLease } from './topicSummaryLease';

/**
 * Runs the release script against a real Redis. Skipped unless `TOPIC_SUMMARY_LEASE_REAL_REDIS_URL`
 * points at a disposable instance:
 *
 *   docker run -d -p 127.0.0.1:6391:6379 redis:7-alpine
 *   TOPIC_SUMMARY_LEASE_REAL_REDIS_URL=redis://127.0.0.1:6391 vitest run apps/server/src/services/redis/topicSummaryLease.realRedis.test.ts
 */
const url = process.env.TOPIC_SUMMARY_LEASE_REAL_REDIS_URL;

describe.skipIf(!url)('topicSummaryLease (real Redis)', () => {
  const prefix = `topic-summary-lease-test-${Date.now()}`;
  const key = `${prefix}:aiGeneration:topic_summary_lease:v1:tpc_1`;
  let lease: typeof topicSummaryLease;
  let raw: IORedisClient;

  beforeAll(async () => {
    vi.resetModules();
    process.env.REDIS_URL = url;
    process.env.REDIS_PREFIX = prefix;
    lease = (await import('./topicSummaryLease')).topicSummaryLease;
    const { default: IORedis } = await import('ioredis');
    raw = new IORedis(url!);
  });

  afterAll(async () => {
    const keys = (await raw?.keys(`${prefix}:*`)) ?? [];
    if (keys.length > 0) await raw.del(...keys);
    raw?.disconnect();
  });

  it('admits one of many at once, and the next one after a release', async () => {
    const all = await Promise.all(Array.from({ length: 10 }, () => lease.acquire('tpc_1')));
    const held = all.filter(Boolean);
    expect(held).toHaveLength(1);
    expect(await raw.pttl(key)).toBeGreaterThan(9 * 60 * 1000);

    await held[0]!.release();
    expect(await raw.exists(key)).toBe(0);
    expect(await lease.acquire('tpc_1')).toBeDefined();
  });

  it('leaves the lease of the next holder alone when released late', async () => {
    await raw.del(key);
    const lapsed = await lease.acquire('tpc_1');
    await raw.del(key);
    await lease.acquire('tpc_1');

    await lapsed!.release();
    expect(await raw.exists(key)).toBe(1);
  });
});
