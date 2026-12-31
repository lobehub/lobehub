import type { ContextReplaySnapshot } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { snapshotStore } from './snapshots';

const own = vi.hoisted(() => ({ getMany: vi.fn(), replace: vi.fn() }));

vi.mock('@/server/services/redis', () => ({ redisService: { contextReplay: own } }));

const idsOf = (count: number) => Array.from({ length: count }, (_, at) => `m${at}`);
const snapshotOf = (invocationId: string) => ({ invocationId }) as ContextReplaySnapshot;

/** Go, which has a snapshot of each message in `kept` and answers for at most `most` at once. */
const engine = (kept: string[], most = 64) => {
  const seen = { asked: [] as string[][], atOnce: 0, running: 0 };
  const getView = vi.fn(async ({ snapshotIds }: { snapshotIds: string[] }) => {
    seen.asked.push(snapshotIds);
    seen.atOnce = Math.max(seen.atOnce, ++seen.running);
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    seen.running--;
    return {
      remainingSnapshotIds: snapshotIds.slice(most),
      snapshots: snapshotIds.slice(0, most).map((id) => ({
        assistantMessageId: id,
        snapshotJson: kept.includes(id) ? JSON.stringify(snapshotOf(id)) : '',
      })),
    };
  });
  return { getView, seen, ...snapshotStore({ getView: getView as any }) };
};

beforeEach(() => {
  own.getMany.mockReset().mockResolvedValue({ snapshots: {}, storeFailed: false });
});

describe('snapshotStore', () => {
  it('asks for the snapshots of a long topic several requests at a time', async () => {
    const ids = idsOf(700);
    const { seen, store } = engine(['m699', 'm3', 'm300']);

    const { snapshots } = await store.getMany('user', ids);

    expect(Object.keys(snapshots)).toEqual(['m3', 'm300', 'm699']);
    expect(seen.asked.flat().sort()).toEqual([...ids].sort());
    expect(Math.max(...seen.asked.map((asked) => asked.length))).toBe(64);
    expect(seen.atOnce).toBe(4);
  });

  it('asks again for what a full response left out', async () => {
    const ids = idsOf(130);
    const { seen, store } = engine(ids, 40);

    const { snapshots } = await store.getMany('user', ids);

    expect(Object.keys(snapshots)).toEqual(ids);
    expect(seen.asked.flat()).toHaveLength(130 + 24 + 24);
  });

  it('hands over what only the store of this server has', async () => {
    own.getMany.mockResolvedValue({ snapshots: { m1: snapshotOf('m1') }, storeFailed: true });
    const { previous, store } = engine(['m0']);

    await expect(store.getMany('user', idsOf(3))).resolves.toEqual({
      snapshots: { m0: snapshotOf('m0'), m1: snapshotOf('m1') },
      storeFailed: true,
    });

    expect(own.getMany).toHaveBeenCalledWith('user', ['m1', 'm2']);
    expect(previous).toEqual({ m1: JSON.stringify(snapshotOf('m1')) });
  });

  it('leaves out the ones of the engine when the engine reads them itself', async () => {
    own.getMany.mockResolvedValue({ snapshots: { m1: snapshotOf('m1') }, storeFailed: false });
    const { getView } = engine(['m0']);
    const { previous, store } = snapshotStore({ getView: getView as any }, { readsEngine: false });

    const { snapshots } = await store.getMany('user', idsOf(3));

    expect(getView).not.toHaveBeenCalled();
    expect(snapshots).toEqual({ m1: snapshotOf('m1') });
    expect(own.getMany).toHaveBeenCalledWith('user', idsOf(3));
    expect(previous).toEqual({ m1: JSON.stringify(snapshotOf('m1')) });
  });

  it('fails when one of the requests does', async () => {
    const { getView, store } = engine([]);
    getView.mockRejectedValueOnce(new Error('unavailable'));

    await expect(store.getMany('user', idsOf(200))).rejects.toThrow('unavailable');
    expect(own.getMany).not.toHaveBeenCalled();
  });
});
