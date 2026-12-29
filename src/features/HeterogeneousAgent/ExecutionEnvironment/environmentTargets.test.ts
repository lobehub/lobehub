import type { DeviceListItem } from '@lobechat/types';
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  canPickDirectoryInRow,
  getEnvironmentDeviceStatus,
  groupEnvironmentTargets,
} from './environmentTargets';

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

describe('getEnvironmentDeviceStatus', () => {
  const cloud = (extra: Partial<DeviceListItem>) =>
    device('cloud', {
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      online: false,
      ...extra,
    });
  const label = (item: DeviceListItem) => getEnvironmentDeviceStatus(item).labelKey;

  it('calls an idle cloud machine asleep, with or without a reported phase', () => {
    expect(label(cloud({ managedPhase: 'suspended' }))).toBe('devices.managed.status.sleeping');
    expect(label(cloud({}))).toBe('devices.managed.status.sleeping');
  });

  it('does not call a starting or failed cloud machine asleep', () => {
    expect(label(cloud({ managedPhase: 'waking' }))).toBe('devices.managed.status.starting');
    expect(label(cloud({ managedPhase: 'failed' }))).toBe('devices.managed.status.failed');
  });

  it('marks only a failed or disappearing cloud machine as a problem', () => {
    const isProblem = (item: DeviceListItem) => getEnvironmentDeviceStatus(item).isProblem;

    expect(isProblem(cloud({ managedPhase: 'failed' }))).toBe(true);
    expect(isProblem(cloud({ managedPhase: 'deleting' }))).toBe(true);
    expect(isProblem(cloud({ managedPhase: 'suspended' }))).toBe(false);
    expect(isProblem(cloud({ managedPhase: 'waking' }))).toBe(false);
    expect(isProblem(device('on'))).toBe(false);
    expect(isProblem(device('off', { online: false }))).toBe(false);
  });

  it('waits for the presence check before naming a restored row', () => {
    expect(label(cloud({ managedPhase: 'suspended', onlineUnknown: true }))).toBe(
      'chat:heteroAgent.executionTarget.presenceChecking',
    );
  });

  it('keeps online and offline for connected machines', () => {
    expect(label(device('on'))).toBe('chat:heteroAgent.executionTarget.online');
    expect(label(device('off', { online: false }))).toBe(
      'chat:heteroAgent.executionTarget.offline',
    );
  });
});
