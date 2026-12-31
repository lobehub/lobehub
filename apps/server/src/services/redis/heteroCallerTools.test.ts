import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ADD_CALLER_TOOL_CALL_SCRIPT,
  heteroCallerTools,
  RESTORE_CALLER_TOOL_CALLS_SCRIPT,
  TAKE_CALLER_TOOL_CALLS_SCRIPT,
} from './heteroCallerTools';

const hashes = new Map<string, Map<string, string>>();
const redis = vi.hoisted(() => ({
  circuitOpen: false,
  client: null as any,
  configured: true,
  scope: undefined as string | undefined,
}));
vi.mock('@/envs/redis', () => ({ getRedisConfig: () => ({ enabled: redis.configured }) }));
vi.mock('./client', () => ({
  getPatientRedisServiceClient: async (scope: string) => {
    redis.scope = scope;
    return redis.client;
  },
  getRedisServiceClient: async (scope: string) => {
    redis.scope = scope;
    return redis.circuitOpen ? null : redis.client;
  },
}));

const hashOf = (key: string) => {
  if (!hashes.has(key)) hashes.set(key, new Map());
  return hashes.get(key)!;
};

// Mirrors the Lua scripts; heteroCallerTools.realRedis.test.ts runs the scripts themselves.
const scripts: Record<string, (keys: string[], args: string[]) => unknown> = {
  [ADD_CALLER_TOOL_CALL_SCRIPT]: ([pending, settled], [id, json]) => {
    if (hashOf(settled).has(id)) return 0;
    hashOf(pending).set(id, json);
    return 1;
  },
  [RESTORE_CALLER_TOOL_CALLS_SCRIPT]: ([pending, settled], [, ...pairs]) => {
    for (let i = 0; i < pairs.length; i += 2) {
      hashOf(settled).delete(pairs[i]);
      hashOf(pending).set(pairs[i], pairs[i + 1]);
    }
    return 1;
  },
  [TAKE_CALLER_TOOL_CALLS_SCRIPT]: ([pending, settled], [, ...ids]) =>
    ids.filter((id) => {
      if (!hashOf(pending).delete(id)) return false;
      hashOf(settled).set(id, '1');
      return true;
    }),
};

const memoryClient = {
  del: vi.fn(async (...keys: string[]) => keys.filter((key) => hashes.delete(key)).length),
  eval: vi.fn(async (script: string, numkeys: number, ...args: (string | number)[]) =>
    scripts[script](args.slice(0, numkeys).map(String), args.slice(numkeys).map(String)),
  ),
  hgetall: vi.fn(async (key: string) => Object.fromEntries(hashOf(key))),
};

beforeEach(() => {
  hashes.clear();
  vi.clearAllMocks();
  redis.client = memoryClient;
  redis.circuitOpen = false;
  redis.configured = true;
});

const call = (id: string, createdAt: number) => ({
  arguments: '{"op":"extrude"}',
  createdAt,
  id,
  name: 'cad_step',
});

describe('redisService.heteroCallerTools', () => {
  it('lists the pending calls of one run, oldest first, under the agent-run scope', async () => {
    await heteroCallerTools.add('op-1', call('b', 2));
    await heteroCallerTools.add('op-1', call('a', 1));
    await heteroCallerTools.add('op-2', call('c', 3));

    expect(redis.scope).toBe('agentRun');
    expect(memoryClient.eval).toHaveBeenCalledWith(
      ADD_CALLER_TOOL_CALL_SCRIPT,
      2,
      'hetero_caller_tools:v1:op-1',
      expect.stringContaining('op-1'),
      'b',
      JSON.stringify(call('b', 2)),
      2 * 60 * 60,
    );
    expect(await heteroCallerTools.list('op-1')).toEqual([call('a', 1), call('b', 2)]);
  });

  it('takes only the calls still pending, so a second submit of the same id gets nothing', async () => {
    await heteroCallerTools.add('op-1', call('a', 1));
    await heteroCallerTools.add('op-1', call('b', 2));

    expect(await heteroCallerTools.take('op-1', ['a', 'zzz'])).toEqual(['a']);
    expect(await heteroCallerTools.take('op-1', ['a'])).toEqual([]);
    expect(await heteroCallerTools.list('op-1')).toEqual([call('b', 2)]);
  });

  it('keeps an answered call answered when the device sends its request again', async () => {
    await heteroCallerTools.add('op-1', call('a', 1));
    expect(await heteroCallerTools.take('op-1', ['a'])).toEqual(['a']);

    await heteroCallerTools.add('op-1', call('a', 1));

    expect(await heteroCallerTools.list('op-1')).toEqual([]);
    expect(await heteroCallerTools.take('op-1', ['a'])).toEqual([]);
  });

  it('puts taken calls back so their results can be submitted again', async () => {
    await heteroCallerTools.add('op-1', call('a', 1));
    await heteroCallerTools.add('op-1', call('b', 2));
    await heteroCallerTools.take('op-1', ['a', 'b']);

    await heteroCallerTools.restore('op-1', [call('b', 2)]);

    expect(await heteroCallerTools.list('op-1')).toEqual([call('b', 2)]);
    expect(await heteroCallerTools.take('op-1', ['b'])).toEqual(['b']);
  });

  it('keeps serving pending calls while the send-path Redis circuit is open', async () => {
    await heteroCallerTools.add('op-1', call('a', 1));
    redis.circuitOpen = true;

    expect(await heteroCallerTools.available()).toBe(true);
    expect(await heteroCallerTools.list('op-1')).toEqual([call('a', 1)]);
    expect(await heteroCallerTools.take('op-1', ['a'])).toEqual(['a']);
  });

  it('fails loudly instead of reading as an empty run when Redis is away', async () => {
    await heteroCallerTools.add('op-1', call('a', 1));
    await heteroCallerTools.clear('op-1');
    expect(await heteroCallerTools.list('op-1')).toEqual([]);

    redis.client = null;
    await expect(heteroCallerTools.add('op-1', call('a', 1))).rejects.toThrow(
      'Caller tool calls could not reach Redis',
    );
    await expect(heteroCallerTools.list('op-1')).rejects.toThrow(
      'Caller tool calls could not reach Redis',
    );
    await expect(heteroCallerTools.take('op-1', ['a'])).rejects.toThrow(
      'Caller tool calls could not reach Redis',
    );
  });

  it('tells a server without Redis apart from one that cannot reach it', async () => {
    redis.configured = false;
    redis.client = null;

    expect(await heteroCallerTools.available()).toBe(false);
    await expect(heteroCallerTools.list('op-1')).rejects.toThrow(
      'Caller tool calls need Redis, which is not configured',
    );
  });

  it('surfaces a failed write so the ingest batch is retried', async () => {
    memoryClient.eval.mockRejectedValueOnce(new Error('Command timed out'));

    await expect(heteroCallerTools.add('op-1', call('a', 1))).rejects.toThrow('Command timed out');
  });
});
