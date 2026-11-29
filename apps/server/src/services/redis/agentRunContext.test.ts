import { beforeEach, describe, expect, it, vi } from 'vitest';

import { agentRunContext } from './agentRunContext';

const store = new Map<string, string>();
const redis = vi.hoisted(() => ({ client: null as any, scope: undefined as string | undefined }));
vi.mock('./client', () => ({
  getRedisServiceClient: async (scope: string) => {
    redis.scope = scope;
    return redis.client;
  },
}));

const memoryClient = {
  get: vi.fn(async (key: string) => store.get(key) ?? null),
  set: vi.fn(async (key: string, value: string) => {
    store.set(key, value);
    return 'OK';
  }),
};

const fragment = {
  content: { text: 'boards', type: 'text' },
  placement: 'virtual_tail',
  presentation: 'tool_result',
  wrapper: { tag: 'canvas_snapshot' },
} as const;

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
  redis.client = memoryClient;
});

describe('redisService.agentRunContext', () => {
  it('keeps the latest replacement per run under the agent-run scope', async () => {
    expect(await agentRunContext.set('op-1', [fragment])).toBe(true);

    expect(redis.scope).toBe('agentRun');
    expect(memoryClient.set).toHaveBeenCalledWith(
      'run_context:v1:op-1',
      JSON.stringify([fragment]),
      { px: 7 * 24 * 60 * 60 * 1000 },
    );
    expect(await agentRunContext.get('op-1')).toEqual([fragment]);
    expect(await agentRunContext.get('op-2')).toBeUndefined();
  });

  it('keeps an empty replacement apart from no replacement', async () => {
    await agentRunContext.set('op-1', []);
    expect(await agentRunContext.get('op-1')).toEqual([]);
  });

  it('reports a write it could not make, and reads nothing it cannot parse', async () => {
    redis.client = null;
    expect(await agentRunContext.set('op-1', [fragment])).toBe(false);
    expect(await agentRunContext.get('op-1')).toBeUndefined();

    redis.client = memoryClient;
    store.set('run_context:v1:op-1', 'not json');
    expect(await agentRunContext.get('op-1')).toBeUndefined();
    memoryClient.set.mockRejectedValueOnce(new Error('down'));
    expect(await agentRunContext.set('op-1', [fragment])).toBe(false);
  });
});
