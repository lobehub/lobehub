import {
  contextReplayMessageIds,
  MessagesEngine,
  withContextReplays,
} from '@lobechat/context-engine';
import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import type * as RedisModule from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';
import { redisService } from './index';

const fakeRedis = vi.hoisted(() => {
  const values = new Map<string, string>();
  return {
    values,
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
});

vi.mock('@/envs/redis', () => ({
  getRedisConfig: () => ({ enabled: true, prefix: 'lobe', tls: false, url: 'redis://test' }),
}));

vi.mock('@/server/modules/Redis', async (importOriginal) => ({
  ...(await importOriginal<typeof RedisModule>()),
  createRedisWithPrefix: async () => fakeRedis,
  tryInitializeRedisWithPrefix: async () => fakeRedis,
}));

const userId = 'user-1';
const message = (id: string, role: 'assistant' | 'user') =>
  ({ id, content: `${role} ${id}`, role }) as UIChatMessage;

/** One agent step as the server builds it: read the replay store, build, commit. */
const buildStep = async (invocationId: string, history: UIChatMessage[]) => {
  const { snapshots } = await redisService.contextReplay.getMany(userId, [
    ...contextReplayMessageIds(history),
    invocationId,
  ]);
  const result = await new MessagesEngine({
    contextReplay: {
      committedSnapshot: snapshots[invocationId],
      invocationId,
      runtimeContext: { deviceId: 'device-1', environment: 'local' },
    },
    enableSystemDate: false,
    messages: withContextReplays(history, snapshots),
    model: 'claude-sonnet',
    provider: 'anthropic',
    systemRole: 'persona',
  }).process();
  await redisService.contextReplay.commit(userId, result.metadata.contextReplaySnapshot!);
  return result.messages;
};

describe('context replay store during an agentRun Redis cooldown', () => {
  it('keeps the previous step prefix when another agentRun command failed on the instance', async () => {
    const u1 = message('u1', 'user');
    const a1 = message('a1', 'assistant');
    const a2 = message('a2', 'assistant');

    await buildStep('a1', [u1]);
    const previous = await buildStep('a2', [u1, a1]);
    expect(previous.map((item) => item.content)).toContainEqual(
      expect.stringContaining('<runtime_context source="runtime_configuration">'),
    );

    // Any failed command in the agentRun scope (run slots, run context, task delivery…)
    // opens that scope's send-path circuit on this instance.
    fakeRedis.get.mockRejectedValueOnce(new Error('command timed out'));
    const sibling = await getRedisServiceClient('agentRun');
    await expect(sibling!.get('agentRun:run_slots:v1:user-1')).rejects.toThrow();

    const next = await buildStep('a3', [u1, a1, a2]);

    expect(next.slice(0, previous.length)).toEqual(previous);
  });
});
