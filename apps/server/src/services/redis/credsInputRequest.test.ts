import { beforeEach, describe, expect, it, vi } from 'vitest';

import { credsInputRequest } from './credsInputRequest';

const store = new Map<string, string>();
const redis = vi.hoisted(() => ({ client: null as any }));
vi.mock('./client', () => ({ getRedisServiceClient: async () => redis.client }));

const memoryClient = {
  get: vi.fn(async (key: string) => store.get(key) ?? null),
  set: vi.fn(async (key: string, value: string, options?: { xx?: boolean }) => {
    if (options?.xx && !store.has(key)) return null;
    store.set(key, value);
    return 'OK';
  }),
};

const request = {
  fieldNames: ['FEISHU_APP_SECRET'],
  key: 'feishu-app',
  name: 'Feishu App Secret',
  type: 'kv-env' as const,
  userId: 'user-1',
  workspaceId: null,
};

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
  redis.client = memoryClient;
});

describe('redisService.credsInputRequest', () => {
  it('stores the request for an hour under an unguessable token', async () => {
    const { expiresAt, token } = await credsInputRequest.issue(request);

    expect(token).toMatch(/^[\w-]{32}$/);
    expect(expiresAt - Date.now()).toBeGreaterThan(59 * 60 * 1000);
    expect(memoryClient.set).toHaveBeenCalledWith(
      `creds_input_request:v1:${token}`,
      expect.any(String),
      { ex: 3600 },
    );
    expect(await credsInputRequest.read(token)).toMatchObject({ ...request, expiresAt });
  });

  it('issues a different token for every link', async () => {
    const first = await credsInputRequest.issue(request);
    const second = await credsInputRequest.issue(request);

    expect(first.token).not.toBe(second.token);
  });

  it('marks a request submitted without extending its expiry', async () => {
    const { token } = await credsInputRequest.issue(request);

    expect(await credsInputRequest.markSubmitted(token)).toBe(true);
    expect(memoryClient.set).toHaveBeenLastCalledWith(
      `creds_input_request:v1:${token}`,
      expect.any(String),
      { keepTtl: true, xx: true },
    );
    expect((await credsInputRequest.read(token))?.submittedAt).toEqual(expect.any(Number));
  });

  it('cannot mark a request that expired', async () => {
    expect(await credsInputRequest.markSubmitted('missing')).toBe(false);
  });

  it('refuses to issue a link without Redis and reads nothing', async () => {
    redis.client = null;

    await expect(credsInputRequest.issue(request)).rejects.toThrow('Redis');
    expect(await credsInputRequest.read('any')).toBeNull();
  });
});
