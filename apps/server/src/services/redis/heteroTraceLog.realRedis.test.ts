// @vitest-environment node
import type IORedisClient from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { heteroTraceLog as HeteroTraceLog } from './heteroTraceLog';
import { defineHeteroTraceLogCases } from './heteroTraceLog.cases';

/**
 * Runs the trace log's scripts against a real Redis. Skipped unless
 * `HETERO_TRACE_LOG_REAL_REDIS_URL` points at a disposable instance:
 *
 *   docker run -d -p 127.0.0.1:6394:6379 redis:7-alpine
 *   HETERO_TRACE_LOG_REAL_REDIS_URL=redis://127.0.0.1:6394 bunx vitest run apps/server/src/services/redis/heteroTraceLog.realRedis.test.ts
 */
const url = process.env.HETERO_TRACE_LOG_REAL_REDIS_URL;

describe.skipIf(!url)('heteroTraceLog (real Redis)', () => {
  const prefix = `hetero-trace-log-test-${Date.now()}`;
  let log: typeof HeteroTraceLog;
  let raw: IORedisClient;

  beforeAll(async () => {
    vi.resetModules();
    process.env.REDIS_URL = url;
    process.env.REDIS_PREFIX = prefix;
    log = (await import('./heteroTraceLog')).heteroTraceLog;
    const { default: IORedis } = await import('ioredis');
    raw = new IORedis(url!);
  });

  afterAll(async () => {
    const keys = await raw.keys(`${prefix}:*`);
    if (keys.length > 0) await raw.del(...keys);
    raw.disconnect();
  });

  defineHeteroTraceLogCases(() => log);

  it('expires a log a day after its last append', async () => {
    await log.append('op-ttl', [{ stepIndex: 0 }]);
    const ttl = await raw.ttl(`${prefix}:agentTrace:hetero_log:v1:op-ttl`);
    expect(ttl).toBeGreaterThan(24 * 60 * 60 - 60);
    expect(ttl).toBeLessThanOrEqual(24 * 60 * 60);
  });
});
