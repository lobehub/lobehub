/**
 * @vitest-environment happy-dom
 *
 * Device pool writes: optimistic where the list can paint the change at once,
 * rolled back when the server refuses, and reorders saved one at a time.
 */
import { randomUUID } from 'node:crypto';

import type { DevicePoolListItem } from '@lobechat/types';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheScope } from '@/libs/replica';
import { devicePoolService } from '@/services/devicePool';

import { devicePoolSelectors, useDevicePoolStore } from './index';
import { initialState } from './initialState';

const member = (gatewayDeviceId: string, priority: number) => ({
  available: true,
  gatewayDeviceId,
  id: `m-${gatewayDeviceId}`,
  paused: false,
  priority,
});
const pool = (id: string, extra: Partial<DevicePoolListItem> = {}) =>
  ({
    bindings: { agents: [], hiddenCount: 0 },
    id,
    members: [],
    name: id,
    ...extra,
  }) as unknown as DevicePoolListItem;

const pools = () => devicePoolSelectors.pools(useDevicePoolStore.getState());

/** Load the list once, as the pools view would. */
const seed = async (list: DevicePoolListItem[]) => {
  vi.spyOn(devicePoolService, 'create').mockResolvedValue({} as never);
  const listPools = vi.spyOn(devicePoolService, 'list').mockResolvedValueOnce(list as never);
  await act(() => useDevicePoolStore.getState().createDevicePool({ name: 'seed' }));
  return listPools;
};

beforeEach(() => {
  const scope = `device-pools-${randomUUID()}:personal`;
  vi.spyOn(cacheScope, 'get').mockImplementation(() => scope);
  vi.spyOn(cacheScope, 'use').mockImplementation(() => scope);
  act(() => useDevicePoolStore.setState(initialState, false));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('device pool writes', () => {
  it('rolls an optimistic rename and delete back when the server refuses', async () => {
    const listPools = await seed([pool('p1'), pool('p2')]);
    listPools.mockResolvedValue([pool('p1'), pool('p2')] as never);

    vi.spyOn(devicePoolService, 'update').mockRejectedValue(new Error('FORBIDDEN'));
    await expect(
      act(() => useDevicePoolStore.getState().updateDevicePool({ id: 'p1', name: 'Renamed' })),
    ).rejects.toThrow('FORBIDDEN');
    expect(pools()?.find((p) => p.id === 'p1')?.name).toBe('p1');

    vi.spyOn(devicePoolService, 'delete').mockRejectedValue(new Error('FORBIDDEN'));
    await expect(act(() => useDevicePoolStore.getState().deleteDevicePool('p1'))).rejects.toThrow(
      'FORBIDDEN',
    );
    expect(pools()?.map((p) => p.id)).toEqual(['p1', 'p2']);
  });

  it('saves overlapping reorders of a pool one after another, so the latest drop wins', async () => {
    const before = pool('p1', { members: [member('a', 0), member('b', 1)] as never });
    const listPools = await seed([before]);
    listPools.mockResolvedValue([before] as never);
    vi.spyOn(devicePoolService, 'listStatuses').mockResolvedValue({} as never);

    const calls: string[][] = [];
    let settleFirst!: () => void;
    vi.spyOn(devicePoolService, 'reorderMembers').mockImplementation(async (_poolId, ids) => {
      calls.push(ids);
      if (calls.length === 1) await new Promise<void>((resolve) => (settleFirst = resolve));
      return [] as never;
    });

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = useDevicePoolStore.getState().reorderDevicePoolMembers('p1', ['b', 'a']);
      second = useDevicePoolStore.getState().reorderDevicePoolMembers('p1', ['a', 'b']);
    });
    await vi.waitFor(() => expect(calls).toEqual([['b', 'a']]));

    settleFirst();
    await act(() => Promise.all([first, second]));
    expect(calls).toEqual([
      ['b', 'a'],
      ['a', 'b'],
    ]);
  });

  it('removes a member by its row id and re-reads the pools and every status', async () => {
    await seed([pool('p1')]);
    const listStatuses = vi
      .spyOn(devicePoolService, 'listStatuses')
      .mockResolvedValue({ p1: { devices: [] } } as never);
    const remove = vi
      .spyOn(devicePoolService, 'removeMember')
      .mockResolvedValue(undefined as never);
    vi.spyOn(devicePoolService, 'list').mockResolvedValue([pool('p1')] as never);

    await act(() => useDevicePoolStore.getState().removeDevicePoolMember('p1', 'm-a'));

    expect(remove).toHaveBeenCalledWith('p1', 'm-a');
    expect(listStatuses).toHaveBeenCalledTimes(1);
    expect(devicePoolSelectors.poolStatus('p1')(useDevicePoolStore.getState())).toEqual({
      devices: [],
    });
  });
});
