import { describe, expect, it, vi } from 'vitest';

import { heteroTraceLog } from './heteroTraceLog';
import { defineHeteroTraceLogCases } from './heteroTraceLog.cases';

const getRedisServiceClient = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ getRedisServiceClient }));

/** Emulates the append and read scripts over in-memory lists. */
const createFakeRedis = () => {
  const lists = new Map<string, string[]>();
  return {
    del: vi.fn(async (key: string) => Number(lists.delete(key))),
    eval: vi.fn(async (script: string, _numKeys: number, key: string, ...args: any[]) => {
      if (script.includes("'RPUSH'")) {
        lists.set(key, [...(lists.get(key) ?? []), String(args[1])]);
        return 1;
      }
      if (script.includes("'LRANGE'")) {
        return (lists.get(key) ?? []).slice(Number(args[0]), Number(args[1]) + 1);
      }
      throw new Error('unexpected script');
    }),
    lists,
  };
};

describe('heteroTraceLog (in-memory)', () => {
  const redis = createFakeRedis();
  getRedisServiceClient.mockResolvedValue(redis);
  defineHeteroTraceLogCases(() => heteroTraceLog);

  it('stores each batch as one compressed entry and expires the log a day later', async () => {
    const content = 'the same line again\n'.repeat(500);
    await heteroTraceLog.append('op-size', [{ data: { content } }]);

    const [entry] = redis.lists.get('hetero_log:v1:op-size')!;
    expect(entry.length).toBeLessThan(content.length / 10);
    expect(redis.eval).toHaveBeenLastCalledWith(
      expect.stringContaining("'EXPIRE'"),
      1,
      'hetero_log:v1:op-size',
      24 * 60 * 60,
      entry,
    );
  });
});

describe('heteroTraceLog without Redis', () => {
  it('throws on every method, so an unreachable log never reads as empty', async () => {
    getRedisServiceClient.mockResolvedValueOnce(null);
    await expect(heteroTraceLog.append('op', [])).rejects.toThrow('Redis is unavailable');

    getRedisServiceClient.mockResolvedValueOnce(null);
    await expect(heteroTraceLog.read('op')).rejects.toThrow('Redis is unavailable');

    getRedisServiceClient.mockResolvedValueOnce(null);
    await expect(heteroTraceLog.remove('op')).rejects.toThrow('Redis is unavailable');
  });
});
