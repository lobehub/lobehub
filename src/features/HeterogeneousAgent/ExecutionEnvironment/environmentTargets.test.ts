import type { DeviceListItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { canPickDirectoryInRow, groupEnvironmentTargets } from './environmentTargets';

const device = (deviceId: string, extra: Partial<DeviceListItem> = {}) =>
  ({
    channels: extra.online === false ? [] : [{ channel: 'desktop' }],
    deviceId,
    online: true,
    scope: 'workspace',
    visibility: 'public',
    ...extra,
  }) as DeviceListItem;

const ids = (devices: DeviceListItem[]) => devices.map((item) => item.deviceId);
const currentMachine = { ids: [] } as unknown as Parameters<
  typeof groupEnvironmentTargets
>[0]['currentMachine'];

describe('groupEnvironmentTargets', () => {
  it('leaves machines only the caller can reach out of the workspace default', () => {
    const pool = [device('shared'), device('mine', { visibility: 'private' })];

    expect(
      ids(groupEnvironmentTargets({ currentMachine, pool, scope: 'workspace' }).connected),
    ).toEqual(['shared']);
    expect(
      ids(groupEnvironmentTargets({ currentMachine, pool, scope: 'self' }).connected).sort(),
    ).toEqual(['mine', 'shared']);
  });

  it('folds offline machines but keeps the current pick in view', () => {
    const pool = [
      device('on'),
      device('off', { online: false }),
      device('picked', { online: false }),
    ];
    const groups = groupEnvironmentTargets({ currentMachine, pickedDeviceId: 'picked', pool });

    expect(ids(groups.connected)).toEqual(['on', 'picked']);
    expect(ids(groups.offline)).toEqual(['off']);
  });
});

describe('canPickDirectoryInRow', () => {
  it('does not let "Only me" change the directory everyone shares on a device', () => {
    expect(
      canPickDirectoryInRow({ device: device('shared'), scope: 'self', usesPersonalSlot: false }),
    ).toBe(false);
    expect(
      canPickDirectoryInRow({
        device: device('mine', { visibility: 'private' }),
        scope: 'self',
        usesPersonalSlot: false,
      }),
    ).toBe(true);
    expect(canPickDirectoryInRow({ scope: 'self', usesPersonalSlot: true })).toBe(true);
    expect(
      canPickDirectoryInRow({
        device: device('shared'),
        scope: 'workspace',
        usesPersonalSlot: false,
      }),
    ).toBe(true);
  });
});
