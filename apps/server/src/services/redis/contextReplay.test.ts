import { createHash } from 'node:crypto';

import type { ContextReplaySnapshot } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RedisKeys } from '@/server/modules/Redis';

import { CONTEXT_REPLAY_TTL_SECONDS } from './contextReplay';
import type { redisService as RedisService } from './index';

const getRedisServiceClient = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ getRedisServiceClient }));
const redisConfig = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/envs/redis', () => ({ getRedisConfig: () => redisConfig }));

const createFakeRedis = () => {
  const values = new Map<string, string>();
  const ttls = new Map<string, number>();
  const expire = vi.fn(async (key: string, seconds: number) => {
    if (!values.has(key)) return 0;
    ttls.set(key, seconds);
    return 1;
  });
  return {
    ttls,
    values,
    expire,
    /** Runs the verified-renewal script: renew a key only while its SHA-1 matches. */
    eval: vi.fn(async (_script: string, count: number, ...args: (string | number)[]) => {
      const keys = args.slice(0, count) as string[];
      const [seconds, ...hashes] = args.slice(count);
      return Promise.all(
        keys.map(async (key, index) => {
          const value = values.get(key);
          if (value === undefined) return 0;
          if (createHash('sha1').update(value).digest('hex') !== hashes[index]) return -1;
          await expire(key, Number(seconds));
          return 1;
        }),
      );
    }),
    get: vi.fn(async (key: string) => values.get(key) ?? null),
    mget: vi.fn(async (...keys: string[]) => keys.map((key) => values.get(key) ?? null)),
    pipeline: () => {
      const queued: Array<() => Promise<unknown>> = [];
      const pipe = {
        expire: (key: string, seconds: number) => {
          queued.push(() => expire(key, seconds));
          return pipe;
        },
        exec: async () => Promise.all(queued.map(async (run) => [null, await run()])),
      };
      return pipe;
    },
    set: vi.fn(async (key: string, value: string, options?: { ex?: number; nx?: boolean }) => {
      if (options?.nx && values.has(key)) return null;
      values.set(key, value);
      if (options?.ex) ttls.set(key, options.ex);
      return 'OK';
    }),
  };
};

const snapshot = (invocationId: string, content: string): ContextReplaySnapshot => ({
  changes: [{ key: 'SystemDateProvider', messages: [{ content, role: 'user' }], sourceIds: [] }],
  invocationId,
  sessionKey: 'anthropic:claude:default:agent',
  sourceIds: [],
  version: 1,
});

describe('redisService.contextReplay', () => {
  let redis: ReturnType<typeof createFakeRedis>;
  let redisService: typeof RedisService;

  beforeEach(async () => {
    redis = createFakeRedis();
    getRedisServiceClient.mockResolvedValue(redis);
    // The process cache lives at module scope; each test starts with an empty one.
    vi.resetModules();
    ({ redisService } = await import('./index'));
  });

  /** A snapshot another instance committed: in Redis, not in this process. */
  const seed = (userId: string, value: ContextReplaySnapshot) =>
    redis.values.set(
      RedisKeys.contextReplay.snapshot(userId, value.invocationId),
      JSON.stringify({ ...value, createdBy: userId }),
    );
  const mgetKeys = () => redis.mget.mock.calls.flat();

  afterEach(() => {
    vi.useRealTimers();
    getRedisServiceClient.mockReset();
    redisConfig.enabled = false;
  });

  it('keeps the first committed snapshot of an invocation', async () => {
    const first = await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'first'));
    const second = await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'second'));

    expect(first).toEqual({ ...snapshot('msg-1', 'first'), createdBy: 'user-1' });
    expect(second).toEqual(first);
    expect([...redis.ttls.values()]).toEqual([CONTEXT_REPLAY_TTL_SECONDS]);
  });

  it('reads back only the snapshots the same user committed', async () => {
    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'mine'));
    await redisService.contextReplay.commit('user-2', snapshot('msg-2', 'theirs'));

    const { snapshots: read } = await redisService.contextReplay.getMany('user-1', [
      'msg-1',
      'msg-2',
    ]);

    expect(Object.keys(read)).toEqual(['msg-1']);
    expect(read['msg-1'].changes[0].messages[0].content).toBe('mine');
  });

  it('renews the expiry of the snapshots a call downloads', async () => {
    seed('user-1', snapshot('msg-1', 'kept'));

    await redisService.contextReplay.getMany('user-1', ['msg-1', 'msg-missing']);

    expect([...redis.ttls.values()]).toEqual([CONTEXT_REPLAY_TTL_SECONDS]);
  });

  it('downloads only the snapshots this process does not hold yet', async () => {
    seed('user-1', snapshot('msg-1', 'earlier turn'));
    await redisService.contextReplay.getMany('user-1', ['msg-1', 'msg-2']);
    await redisService.contextReplay.commit('user-1', snapshot('msg-2', 'this step'));
    redis.mget.mockClear();

    const { snapshots } = await redisService.contextReplay.getMany('user-1', [
      'msg-1',
      'msg-2',
      'msg-3',
    ]);

    expect(mgetKeys()).toEqual([RedisKeys.contextReplay.snapshot('user-1', 'msg-3')]);
    expect(Object.keys(snapshots)).toEqual(['msg-1', 'msg-2']);
    expect(snapshots['msg-1'].changes[0].messages[0].content).toBe('earlier turn');
  });

  it('reads the replacement once the cached key could have expired', async () => {
    vi.useFakeTimers();
    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'old'));
    vi.advanceTimersByTime(CONTEXT_REPLAY_TTL_SECONDS * 1000);
    seed('user-1', snapshot('msg-1', 'replacement'));

    const { snapshots } = await redisService.contextReplay.getMany('user-1', ['msg-1']);

    expect(snapshots['msg-1'].changes[0].messages[0].content).toBe('replacement');
  });

  it('caches a download only after its renewal confirms the key', async () => {
    seed('user-1', snapshot('msg-1', 'kept'));
    redis.eval.mockRejectedValueOnce(new Error('x'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await redisService.contextReplay.getMany('user-1', ['msg-1']);
    expect([...redis.ttls.values()]).toEqual([CONTEXT_REPLAY_TTL_SECONDS]);
    warn.mockRestore();
    await redisService.contextReplay.getMany('user-1', ['msg-1']);
    await redisService.contextReplay.getMany('user-1', ['msg-1']);

    expect(redis.mget).toHaveBeenCalledTimes(2);
  });

  it('stops serving a cached snapshot whose key Redis no longer holds', async () => {
    vi.useFakeTimers();
    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'evicted'));
    vi.advanceTimersByTime(10 * 60 * 1000);
    redis.values.clear();

    const { snapshots } = await redisService.contextReplay.getMany('user-1', ['msg-1']);

    expect(snapshots).toEqual({});
  });

  it('reads Redis again for a commit that fell back while Redis was down', async () => {
    getRedisServiceClient.mockResolvedValueOnce(null);
    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'local fallback'));
    seed('user-1', snapshot('msg-1', 'committed elsewhere'));

    const { snapshots } = await redisService.contextReplay.getMany('user-1', ['msg-1']);

    expect(snapshots['msg-1'].changes[0].messages[0].content).toBe('committed elsewhere');
  });

  it('returns a fallback commit when Redis is back but the read still fails', async () => {
    getRedisServiceClient.mockResolvedValueOnce(null);
    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'local fallback'));
    redis.mget.mockRejectedValue(new Error('down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const read = await redisService.contextReplay.getMany('user-1', ['msg-1']);

    expect(read.storeFailed).toBe(true);
    expect(read.snapshots['msg-1'].changes[0].messages[0].content).toBe('local fallback');
    warn.mockRestore();
  });

  it('renews a cached snapshot whose entry a concurrent commit dropped mid-read', async () => {
    vi.useFakeTimers();
    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'kept'));
    vi.advanceTimersByTime(10 * 60 * 1000);
    redis.mget.mockImplementationOnce(async (...keys: string[]) => {
      await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'retry'));
      return keys.map(() => null);
    });

    const { snapshots } = await redisService.contextReplay.getMany('user-1', ['msg-1', 'msg-2']);

    expect(snapshots['msg-1'].changes[0].messages[0].content).toBe('kept');
  });

  it('does not extend a confirmed snapshot by reading it during an outage', async () => {
    vi.useFakeTimers();
    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'old'));
    vi.advanceTimersByTime(55 * 60 * 1000);
    getRedisServiceClient.mockResolvedValueOnce(null);
    await redisService.contextReplay.getMany('user-1', ['msg-1']);
    vi.advanceTimersByTime(6 * 60 * 1000);
    redis.values.clear();
    seed('user-1', snapshot('msg-1', 'replacement'));

    const { snapshots } = await redisService.contextReplay.getMany('user-1', ['msg-1']);

    expect(snapshots['msg-1'].changes[0].messages[0].content).toBe('replacement');
  });

  it('drops its cached copy when a commit finds another worker’s snapshot', async () => {
    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'evicted'));
    redis.values.clear();
    seed('user-1', snapshot('msg-1', 'replacement'));

    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'retry'));
    const { snapshots } = await redisService.contextReplay.getMany('user-1', ['msg-1']);

    expect(snapshots['msg-1'].changes[0].messages[0].content).toBe('replacement');
  });

  it('stops serving a cached snapshot whose key Redis evicted and another worker recreated', async () => {
    vi.useFakeTimers();
    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'evicted'));
    vi.advanceTimersByTime(10 * 60 * 1000);
    redis.values.clear();
    seed('user-1', snapshot('msg-1', 'replacement'));

    const first = await redisService.contextReplay.getMany('user-1', ['msg-1']);
    const second = await redisService.contextReplay.getMany('user-1', ['msg-1']);

    expect(first.snapshots).toEqual({});
    expect(second.snapshots['msg-1'].changes[0].messages[0].content).toBe('replacement');
  });

  it('hands every read its own copy of a cached snapshot', async () => {
    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'original'));

    const first = await redisService.contextReplay.getMany('user-1', ['msg-1']);
    first.snapshots['msg-1'].changes[0].messages[0].content = 'mutated';
    const second = await redisService.contextReplay.getMany('user-1', ['msg-1']);

    expect(second.snapshots['msg-1'].changes[0].messages[0].content).toBe('original');
  });

  it('renews a cached snapshot only once its last renewal is ten minutes old', async () => {
    vi.useFakeTimers();
    await redisService.contextReplay.commit('user-1', snapshot('msg-1', 'kept'));
    redis.expire.mockClear();

    await redisService.contextReplay.getMany('user-1', ['msg-1']);
    expect(redis.expire).not.toHaveBeenCalled();

    vi.advanceTimersByTime(10 * 60 * 1000);
    await redisService.contextReplay.getMany('user-1', ['msg-1']);
    await redisService.contextReplay.getMany('user-1', ['msg-1']);

    expect(redis.expire).toHaveBeenCalledTimes(1);
    expect(redis.mget).not.toHaveBeenCalled();
  });

  it('falls back to process memory that expires when Redis is unavailable', async () => {
    vi.useFakeTimers();
    getRedisServiceClient.mockResolvedValue(null);

    await redisService.contextReplay.commit('user-1', snapshot('msg-local', 'local'));
    expect(
      Object.keys((await redisService.contextReplay.getMany('user-1', ['msg-local'])).snapshots),
    ).toEqual(['msg-local']);

    vi.advanceTimersByTime(CONTEXT_REPLAY_TTL_SECONDS * 1000 + 1);
    expect((await redisService.contextReplay.getMany('user-1', ['msg-local'])).snapshots).toEqual(
      {},
    );
  });

  it('rejects a snapshot written for another invocation id', async () => {
    await expect(
      redisService.contextReplay.commit('user-1', snapshot('msg-1', 'x'), 'msg-2'),
    ).rejects.toThrow('another invocation');
  });
  it('retries a failed read once before falling back to process memory', async () => {
    seed('user-1', snapshot('msg-retry', 'committed'));
    redis.mget.mockRejectedValueOnce(new Error('connection reset'));

    const read = await redisService.contextReplay.getMany('user-1', ['msg-retry']);

    expect(read.storeFailed).toBe(false);
    expect(read.snapshots['msg-retry']).toEqual({
      ...snapshot('msg-retry', 'committed'),
      createdBy: 'user-1',
    });
  });

  it('reports a read that fell back to process memory', async () => {
    redis.mget.mockRejectedValue(new Error('down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const read = await redisService.contextReplay.getMany('user-1', ['msg-down']);

    expect(read).toEqual({ snapshots: {}, storeFailed: true });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('keeps cached snapshots but reports the failure when the rest cannot be downloaded', async () => {
    await redisService.contextReplay.commit('user-1', snapshot('msg-cached', 'cached'));
    redis.mget.mockRejectedValue(new Error('down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const read = await redisService.contextReplay.getMany('user-1', ['msg-cached', 'msg-new']);

    expect(Object.keys(read.snapshots)).toEqual(['msg-cached']);
    expect(read.storeFailed).toBe(true);
    warn.mockRestore();
  });

  it('reports a read that could not reach an enabled Redis', async () => {
    redisConfig.enabled = true;
    getRedisServiceClient.mockResolvedValue(null);

    const read = await redisService.contextReplay.getMany('user-1', ['msg-unreachable']);

    expect(read).toEqual({ snapshots: {}, storeFailed: true });
  });

  it('retries a failed commit once so other instances can read it', async () => {
    redis.set.mockRejectedValueOnce(new Error('connection reset'));

    await redisService.contextReplay.commit('user-1', snapshot('msg-commit', 'committed'));

    expect([...redis.values.keys()].some((key) => key.endsWith('msg-commit'))).toBe(true);
  });
});
