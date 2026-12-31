// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { inboundWebhook } from './inboundWebhook';

const { getAgentRuntimeRedisClient, getRedisServiceClient } = vi.hoisted(() => ({
  getAgentRuntimeRedisClient: vi.fn(),
  getRedisServiceClient: vi.fn(),
}));
vi.mock('./client', () => ({ getAgentRuntimeRedisClient, getRedisServiceClient }));

let domain: typeof inboundWebhook;
const store = new Map<string, number>();
const deleteClaim = async (key: string) => Number(store.delete(key));
const setClaim = async (key: string, _value: string, options: { nx: boolean; px: number }) => {
  if ((store.get(key) ?? 0) > Date.now() && options.nx) return null;
  store.set(key, Date.now() + options.px);
  return 'OK';
};
const redis = { del: vi.fn(deleteClaim), set: vi.fn(setClaim) };

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  redis.del.mockImplementation(deleteClaim);
  redis.set.mockImplementation(setClaim);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-13T10:00:00Z'));
  store.clear();
  getRedisServiceClient.mockResolvedValue(redis);
  ({ inboundWebhook: domain } = await import('./inboundWebhook'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const claim = (method: 'claimWakeWindow' | 'claimCheck' | 'claimMaintenance' | 'claimSweep') =>
  method === 'claimSweep' ? domain.claimSweep() : domain[method]('webhook');

describe('inbound webhook Redis claim policy', () => {
  it.each([
    ['claimWakeWindow', 'wake:v1:webhook', 10_000],
    ['claimCheck', 'check:v1:webhook', 30_000],
    ['claimMaintenance', 'maintenance:v1:webhook', 60_000],
    ['claimSweep', 'sweep:v1:slot', 60_000],
  ] as const)('uses the %s lease and reopens exactly at its expiry', async (method, key, ttl) => {
    expect(await claim(method)).toBe(true);
    expect(await claim(method)).toBe(false);
    expect(getRedisServiceClient).toHaveBeenCalledWith('inboundWebhook');
    expect(redis.set).toHaveBeenCalledWith(key, '1', { nx: true, px: ttl });
    vi.advanceTimersByTime(ttl - 1);
    expect(await claim(method)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(await claim(method)).toBe(true);
  });

  it('isolates subscriptions and claim purposes', async () => {
    expect(await domain.claimWakeWindow('webhook-a')).toBe(true);
    expect(await domain.claimWakeWindow('webhook-b')).toBe(true);
    expect(await domain.claimCheck('webhook-a')).toBe(true);
    expect(await domain.claimMaintenance('webhook-a')).toBe(true);
    expect(await domain.claimSweep()).toBe(true);
    expect(await domain.claimWakeWindow('webhook-a')).toBe(false);
  });

  it('keeps process-local leases with expiry while Redis is unavailable', async () => {
    getRedisServiceClient.mockResolvedValue(null);
    expect(await domain.claimWakeWindow('fallback')).toBe(true);
    expect(await domain.claimWakeWindow('fallback')).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(await domain.claimWakeWindow('fallback')).toBe(true);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('keeps fallback leases even after Redis command failures', async () => {
    redis.set.mockRejectedValue(new Error('Redis unavailable'));
    expect(await domain.claimCheck('unavailable')).toBe(true);
    expect(await domain.claimCheck('unavailable')).toBe(false);
    vi.advanceTimersByTime(30_000);
    expect(await domain.claimCheck('unavailable')).toBe(true);
  });
});

describe('inbound webhook delivery counter', () => {
  it('counts per scope in fixed minute windows that always carry an expiry', async () => {
    const counters = new Map<string, number>();
    const fakeRedis = {
      incr: vi.fn(async (key: string) => {
        counters.set(key, (counters.get(key) ?? 0) + 1);
        return counters.get(key)!;
      }),
      set: vi.fn(async () => 'OK'),
    };
    getRedisServiceClient.mockResolvedValue(fakeRedis);

    expect(await domain.countDelivery('workspace:ws')).toBe(1);
    expect(await domain.countDelivery('workspace:ws')).toBe(2);
    expect(await domain.countDelivery('user:u1')).toBe(1);
    const minute = Math.floor(Date.now() / 60_000);
    expect(fakeRedis.set).toHaveBeenCalledWith(`deliveries:v2:workspace:ws:${minute}`, '0', {
      ex: 120,
      nx: true,
    });

    vi.setSystemTime(Date.now() + 60_000);
    expect(await domain.countDelivery('workspace:ws')).toBe(1);
  });

  it('caches a workspace member count for five minutes', async () => {
    const values = new Map<string, string>();
    const fakeRedis = {
      get: vi.fn(async (key: string) => values.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => {
        values.set(key, value);
        return 'OK';
      }),
    };
    getRedisServiceClient.mockResolvedValue(fakeRedis);
    const read = vi.fn(async () => 3);
    expect(await domain.workspaceMemberCount('ws', read)).toBe(3);
    await vi.waitFor(() => expect(fakeRedis.set).toHaveBeenCalled());
    expect(fakeRedis.set).toHaveBeenCalledWith('members:v1:ws', '3', { px: 300_000 });
    expect(await domain.workspaceMemberCount('ws', read)).toBe(3);
    expect(read).toHaveBeenCalledOnce();
  });

  it('does not count without Redis, leaving the limit unenforced', async () => {
    getRedisServiceClient.mockResolvedValue(undefined);
    expect(await domain.countDelivery('webhook')).toBeUndefined();
  });
});

describe('merge windows of a webhook group', () => {
  const enter = (group = 'group') => domain.enterWakeWindow('webhook', group);

  it('answers the first delivery at once and merges later ones per 10 seconds', async () => {
    getRedisServiceClient.mockResolvedValue(null);
    expect(await enter()).toBe(0);
    vi.advanceTimersByTime(4000);
    // Asks for the wake at the end of the window; the others go along with it.
    expect(await enter()).toBe(6000);
    vi.advanceTimersByTime(3000);
    expect(await enter()).toBeUndefined();
    expect(await enter('other')).toBe(0);
    // That wake opened the next window.
    vi.advanceTimersByTime(5000);
    expect(await enter()).toBe(8000);
    expect(await enter()).toBeUndefined();
    // Nothing came in for a whole window.
    vi.advanceTimersByTime(18_000);
    expect(await enter()).toBe(0);
  });

  it('asks for a wake again after one could not be queued', async () => {
    getRedisServiceClient.mockResolvedValue(null);
    expect(await enter()).toBe(0);
    await domain.leaveWakeWindow('webhook', 'group');
    expect(await enter()).toBe(0);
  });

  it('keeps them in the Agent Runtime Redis, and in the main one only without it', async () => {
    const agentRuntime = { del: vi.fn(), eval: vi.fn(async () => 2500) };
    const main = { del: vi.fn(), eval: vi.fn(async () => -1) };
    getRedisServiceClient.mockResolvedValue(main);
    getAgentRuntimeRedisClient.mockResolvedValue(agentRuntime);
    expect(await enter()).toBe(2500);
    expect(agentRuntime.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      'inbound-webhook:wake_window:v1:webhook:group',
      10_000,
    );
    expect(main.eval).not.toHaveBeenCalled();

    getAgentRuntimeRedisClient.mockResolvedValue(null);
    expect(await enter()).toBeUndefined();
    expect(main.eval).toHaveBeenCalledOnce();
  });

  it('still wakes while the Agent Runtime Redis is down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    getAgentRuntimeRedisClient.mockRejectedValue(new Error('connection is reconnecting'));
    expect(await enter()).toBe(0);
    expect(await enter()).toBe(10_000);
  });
});
