import { beforeEach, describe, expect, it, vi } from 'vitest';

import { modelWait } from './modelWait';

const { del, get, set } = vi.hoisted(() => ({ del: vi.fn(), get: vi.fn(), set: vi.fn() }));
vi.mock('./client', () => ({
  getRedisServiceClient: async () => ({ del, set }),
  getRedisServiceReadClient: async () => ({ get }),
}));

const wait = { at: 121_000, elapsedMs: 120_000, since: 1000, state: 'first_chunk' as const };

describe('redisService.modelWait', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Date, 'now').mockReturnValue(181_000);
    set.mockResolvedValue('OK');
    del.mockResolvedValue(1);
  });

  it('keeps a notice only for as long as somebody renews it', async () => {
    await modelWait.set('op', wait);
    expect(set).toHaveBeenCalledWith('model_wait:v1:op', JSON.stringify(wait), {
      ex: 150,
    });
    await modelWait.clear('op');
    expect(del).toHaveBeenCalledWith('model_wait:v1:op');
  });

  it('tells how long it has lasted by now', async () => {
    get.mockResolvedValue(JSON.stringify(wait));
    await expect(modelWait.get('op')).resolves.toEqual({ ...wait, elapsedMs: 180_000 });
  });

  it('knows that there is none', async () => {
    get.mockResolvedValue(null);
    await expect(modelWait.get('op')).resolves.toBeNull();
  });

  it.each([
    ['it cannot be read', () => get.mockResolvedValue('{')],
    ['it is of a later version', () => get.mockResolvedValue('{"state":"other"}')],
    ['Redis is away', () => get.mockRejectedValue(new Error('away'))],
  ])('says nothing when %s', async (_, given) => {
    given();
    await expect(modelWait.get('op')).resolves.toBeUndefined();
  });

  it('does not fail a request when Redis is away', async () => {
    set.mockRejectedValue(new Error('away'));
    del.mockRejectedValue(new Error('away'));
    await expect(modelWait.set('op', wait)).resolves.toBeUndefined();
    await expect(modelWait.clear('op')).resolves.toBeUndefined();
  });
});
