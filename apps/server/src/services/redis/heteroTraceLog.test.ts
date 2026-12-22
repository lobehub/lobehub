import { describe, expect, it, vi } from 'vitest';

import { heteroTraceLog } from './heteroTraceLog';
import { defineHeteroTraceLogCases } from './heteroTraceLog.cases';

const getRedisServiceClient = vi.hoisted(() => vi.fn());
const getPatientRedisServiceClient = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ getPatientRedisServiceClient, getRedisServiceClient }));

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
        const list = lists.get(key) ?? [];
        // The page, then the list's length, like the real script.
        return [...list.slice(Number(args[0]), Number(args[1]) + 1), String(list.length)];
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

describe('heteroTraceLog failures', () => {
  it('fails the read when the log is deleted between pages', async () => {
    const redis = createFakeRedis();
    getRedisServiceClient.mockResolvedValue(redis);
    for (let i = 0; i < 70; i++) await heteroTraceLog.append('op-race', [{ i }]);

    // A concurrent finish deletes the list after the first full page.
    const realEval = redis.eval.getMockImplementation()!;
    let pages = 0;
    redis.eval.mockImplementation(async (script, ...rest) => {
      const result = await realEval(script, ...rest);
      if (script.includes("'LRANGE'") && ++pages === 1)
        redis.lists.set('hetero_log:v1:op-race', []);
      return result;
    });

    await expect(heteroTraceLog.read('op-race')).rejects.toThrow('changed while it was read');
  });

  it('throws a payload-free error when Redis rejects an append', async () => {
    const redis = createFakeRedis();
    getRedisServiceClient.mockResolvedValue(redis);
    // ioredis ReplyError keeps the command, and with it the user's payload.
    const replyError = Object.assign(new Error('OOM command not allowed'), {
      command: { args: ['secret-conversation-payload'], name: 'eval' },
    });
    redis.eval.mockRejectedValueOnce(replyError);

    const error = await heteroTraceLog.append('op-oom', [{ content: 'secret' }]).catch((e) => e);

    expect(error.message).toBe('OOM command not allowed');
    expect(error).not.toHaveProperty('command');
    // The original error is the one that carries the payload.
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify([error.message, error.cause])).not.toContain('secret-conversation');
  });

  it('reads a log that only grew while it was read, instead of dropping the whole trace', async () => {
    const redis = createFakeRedis();
    getRedisServiceClient.mockResolvedValue(redis);
    for (let i = 0; i < 3; i++) await heteroTraceLog.append('op-grow', [{ i }]);

    // A late batch lands right after the page was read: the length reply is
    // larger than what was read.
    const realEval = redis.eval.getMockImplementation()!;
    redis.eval.mockImplementation(async (script, ...rest) => {
      const reply = await realEval(script, ...rest);
      if (!script.includes("'LRANGE'") || !Array.isArray(reply)) return reply;
      return [...reply.slice(0, -1), '4'];
    });

    await expect(heteroTraceLog.read('op-grow')).resolves.toEqual([{ i: 0 }, { i: 1 }, { i: 2 }]);
  });

  it('fails the read when the list got shorter than what was read', async () => {
    const redis = createFakeRedis();
    getRedisServiceClient.mockResolvedValue(redis);
    for (let i = 0; i < 3; i++) await heteroTraceLog.append('op-short', [{ i }]);

    const realEval = redis.eval.getMockImplementation()!;
    redis.eval.mockImplementation(async (script, ...rest) => {
      const reply = await realEval(script, ...rest);
      return script.includes("'LRANGE'") && Array.isArray(reply)
        ? [...reply.slice(0, -1), '0']
        : reply;
    });

    await expect(heteroTraceLog.read('op-short')).rejects.toThrow('changed while it was read');
  });

  it('reads an entry it cannot decode as a fixed message, without quoting the bytes', async () => {
    const redis = createFakeRedis();
    getRedisServiceClient.mockResolvedValue(redis);
    // Valid zstd of text that is not JSON: the parse error would quote it.
    const { zstdCompressSync } = await import('node:zlib');
    const entry = zstdCompressSync(Buffer.from('secret-conversation {not json')).toString('base64');
    redis.lists.set('hetero_log:v1:op-corrupt', [entry]);

    const error = await heteroTraceLog.read('op-corrupt').catch((e) => e);

    expect(error.message).toBe('trace log entry is corrupt');
    expect(error.cause).toBeUndefined();
  });

  it('reads on the patient connection when asked, and never on the shared one', async () => {
    const redis = createFakeRedis();
    getPatientRedisServiceClient.mockResolvedValue(redis);
    getRedisServiceClient.mockClear();

    await expect(heteroTraceLog.read('op-patient', { patient: true })).resolves.toEqual([]);

    expect(getPatientRedisServiceClient).toHaveBeenCalledWith('agentTrace');
    expect(getRedisServiceClient).not.toHaveBeenCalled();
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
