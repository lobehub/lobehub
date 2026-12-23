import {
  contextReplayMessageIds,
  MessagesEngine,
  withContextReplays,
} from '@lobechat/context-engine';
import type { UIChatMessage } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as RedisModule from '@/server/modules/Redis';

const { fakeRedis, tryInitializeRedisWithPrefix } = vi.hoisted(() => {
  const values = new Map<string, string>();
  const fakeRedis = {
    values,
    eval: vi.fn(async (_script: string, numkeys: number, ...args: (string | number)[]) => {
      const { runConditionalGetScript } =
        await import('@/server/modules/Redis/conditionalGet.fake');
      return runConditionalGetScript(values, numkeys, args);
    }),
    expire: vi.fn(async () => 1),
    get: vi.fn(async (key: string) => values.get(key) ?? null),
    mget: vi.fn(async (...keys: string[]) => keys.map((key) => values.get(key) ?? null)),
    pipeline: () => {
      const pipe = { expire: () => pipe, exec: async () => [] };
      return pipe;
    },
    set: vi.fn(async (key: string, value: string, options?: { nx?: boolean }) => {
      if (options?.nx && values.has(key)) return null;
      values.set(key, value);
      return 'OK';
    }),
  };
  return { fakeRedis, tryInitializeRedisWithPrefix: vi.fn(async () => fakeRedis) };
});

vi.mock('@/envs/redis', () => ({
  getRedisConfig: () => ({ enabled: true, prefix: 'lobe', tls: false, url: 'redis://test' }),
}));

vi.mock('@/server/modules/Redis', async (importOriginal) => ({
  ...(await importOriginal<typeof RedisModule>()),
  tryInitializeRedisWithPrefix,
}));

const userId = 'user-1';
const message = (id: string, role: 'assistant' | 'user') =>
  ({ id, content: `${role} ${id}`, role }) as UIChatMessage;

/** Fresh module state per test: the circuit cooldowns live at module scope in `client.ts`. */
const load = async () => {
  vi.resetModules();
  const [{ redisService }, { DEFAULT_REDIS_CIRCUIT_POLICY, getRedisServiceClient }] =
    await Promise.all([import('./index'), import('./client')]);
  /** One agent step as the server builds it: read the replay store, build, commit. */
  const buildStep = async (invocationId: string, history: UIChatMessage[]) => {
    const { snapshots, storeFailed } = await redisService.contextReplay.getMany(userId, [
      ...contextReplayMessageIds(history),
      invocationId,
    ]);
    const result = await new MessagesEngine({
      contextReplay: {
        committedSnapshot: snapshots[invocationId],
        invocationId,
        runtimeContext: { deviceId: 'device-1', environment: 'local' },
      },
      messages: withContextReplays(history, snapshots),
      model: 'claude-sonnet',
      provider: 'anthropic',
      systemRole: 'persona',
    }).process();
    await redisService.contextReplay.commit(userId, result.metadata.contextReplaySnapshot!);
    return { messages: result.messages, storeFailed };
  };
  return { buildStep, DEFAULT_REDIS_CIRCUIT_POLICY, getRedisServiceClient };
};

describe('context replay store circuit', () => {
  const u1 = message('u1', 'user');
  const a1 = message('a1', 'assistant');
  const a2 = message('a2', 'assistant');

  beforeEach(() => {
    fakeRedis.values.clear();
    vi.resetAllMocks();
  });

  it('keeps the previous step prefix when another agentRun command failed on the instance', async () => {
    const { buildStep, getRedisServiceClient } = await load();

    await buildStep('a1', [u1]);
    const previous = await buildStep('a2', [u1, a1]);
    expect(previous.messages.map((item) => item.content)).toContainEqual(
      expect.stringContaining('<runtime_context source="runtime_configuration">'),
    );

    // Any failed command in the agentRun scope (run slots, run context, task delivery…)
    // opens that scope's send-path circuit on this instance.
    fakeRedis.get.mockRejectedValueOnce(new Error('command timed out'));
    const sibling = await getRedisServiceClient('agentRun');
    await expect(sibling!.get('agentRun:run_slots:v1:user-1')).rejects.toThrow();

    const next = await buildStep('a3', [u1, a1, a2]);

    expect(next.messages.slice(0, previous.messages.length)).toEqual(previous.messages);
  });

  it('fails fast after its own Redis outage without a new client per call', async () => {
    const { buildStep, DEFAULT_REDIS_CIRCUIT_POLICY } = await load();
    await buildStep('a1', [u1]);

    // Redis stops answering: every command fails (the provider's command timeout).
    fakeRedis.eval.mockRejectedValue(new Error('Command timed out'));
    fakeRedis.mget.mockRejectedValue(new Error('Command timed out'));
    fakeRedis.set.mockRejectedValue(new Error('Command timed out'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // A single failed step is no outage; a run of failed commands opens the circuit.
    for (let i = 0; i < DEFAULT_REDIS_CIRCUIT_POLICY.failureThreshold; i++) {
      const failed = await buildStep(`a2-${i}`, [u1, a1]);
      expect(failed.storeFailed).toBe(true);
    }
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"event":"redis.circuit_open"'));
    const commands =
      fakeRedis.eval.mock.calls.length +
      fakeRedis.mget.mock.calls.length +
      fakeRedis.set.mock.calls.length;
    const clients = tryInitializeRedisWithPrefix.mock.calls.length;

    const startedAt = performance.now();
    const second = await buildStep('a3', [u1, a1, a2]);
    const elapsed = performance.now() - startedAt;

    expect(second.storeFailed).toBe(true);
    expect(elapsed).toBeLessThan(50);
    expect(
      fakeRedis.eval.mock.calls.length +
        fakeRedis.mget.mock.calls.length +
        fakeRedis.set.mock.calls.length,
    ).toBe(commands);
    expect(tryInitializeRedisWithPrefix.mock.calls.length).toBe(clients);
    warn.mockRestore();
  });
});
