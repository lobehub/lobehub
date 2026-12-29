import { beforeEach, describe, expect, it, vi } from 'vitest';

import { heteroActivity } from './heteroActivity';

const { del, get, set } = vi.hoisted(() => ({ del: vi.fn(), get: vi.fn(), set: vi.fn() }));
vi.mock('./client', () => ({ getRedisServiceClient: async () => ({ del, get, set }) }));

describe('redisService.heteroActivity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    get.mockResolvedValue(null);
    set.mockResolvedValue('OK');
    del.mockResolvedValue(1);
  });

  it('stores, reads, and clears lastRealEventAt and waiting state', async () => {
    await heteroActivity.recordActivity('op-1', { at: 1_700_000_000_000, waiting: true });
    expect(set).toHaveBeenCalledWith(
      'hetero_activity:v1:op-1',
      JSON.stringify({ lastRealEventAt: 1_700_000_000_000, waiting: true }),
      { ex: 24 * 60 * 60 },
    );

    get.mockResolvedValueOnce(
      JSON.stringify({ lastRealEventAt: 1_700_000_000_000, waiting: true }),
    );
    await expect(heteroActivity.get('op-1')).resolves.toEqual({
      lastRealEventAt: 1_700_000_000_000,
      waiting: true,
    });

    await heteroActivity.clear('op-1');
    expect(del).toHaveBeenCalledWith('hetero_activity:v1:op-1');
  });

  it('fails open to null on malformed or failed Redis reads', async () => {
    get.mockResolvedValueOnce('not-json');
    await expect(heteroActivity.get('op-bad')).resolves.toBeNull();

    get.mockRejectedValueOnce(new Error('redis down'));
    await expect(heteroActivity.get('op-err')).resolves.toBeNull();
  });
});
