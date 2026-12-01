import type { DeviceListItem, DevicePoolListItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  addablePoolDevices,
  devicePoolMemberState,
  nextPoolPriority,
  poolPriorityOrder,
  reorderDeviceIds,
} from './poolView';

const device = (deviceId: string, extra: Partial<DeviceListItem> = {}) =>
  ({ deviceId, registered: true, scope: 'personal', visibility: null, ...extra }) as DeviceListItem;

const member = (gatewayDeviceId: string | null, priority: number, id = `m-${gatewayDeviceId}`) =>
  ({ gatewayDeviceId, id, priority }) as DevicePoolListItem['members'][number];

describe('devicePoolMemberState', () => {
  it('reads next, queued, skipped and unknown', () => {
    expect(devicePoolMemberState()).toEqual({ kind: 'unknown' });
    expect(devicePoolMemberState({ rank: 0 } as any)).toEqual({ kind: 'next' });
    expect(devicePoolMemberState({ rank: 2 } as any)).toEqual({ kind: 'queued', position: 3 });
    expect(devicePoolMemberState({ rank: 0, skipReason: 'offline' } as any)).toEqual({
      kind: 'skipped',
      reason: 'offline',
    });
  });
});

describe('addablePoolDevices', () => {
  const devices = [
    device('mine'),
    device('in-pool'),
    device('ghost', { registered: false }),
    device('shared', { scope: 'workspace', visibility: 'public' }),
    device('private', { scope: 'workspace', visibility: 'private' }),
  ];

  it('offers a personal pool the caller’s personal devices not yet in it', () => {
    const pool = { members: [member('in-pool', 0)], workspaceId: null };
    expect(addablePoolDevices(devices, pool).map((d) => d.deviceId)).toEqual(['mine']);
  });

  it('offers a workspace pool only the shared workspace devices', () => {
    const pool = { members: [], workspaceId: 'ws' };
    expect(addablePoolDevices(devices, pool).map((d) => d.deviceId)).toEqual(['shared']);
  });
});

describe('priority helpers', () => {
  const pool = { members: [member('b', 2), member('a', 0), member('c', 2)] };

  it('orders member ids by priority, keeping list order for ties', () => {
    expect(poolPriorityOrder(pool)).toEqual(['m-a', 'm-b', 'm-c']);
  });

  it('saves the gateway ids of a dragged order, skipping devices the caller cannot see', () => {
    const withHidden = { members: [...pool.members, member(null, 3, 'm-hidden')] };
    expect(reorderDeviceIds(withHidden, ['m-c', 'm-hidden', 'm-a', 'm-b'])).toEqual([
      'c',
      'a',
      'b',
    ]);
  });

  it('puts a new device after every member', () => {
    expect(nextPoolPriority(pool)).toBe(3);
    expect(nextPoolPriority({ members: [] })).toBe(0);
  });
});
