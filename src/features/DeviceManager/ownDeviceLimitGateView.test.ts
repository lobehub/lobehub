import type { DeviceListItem, WorkspacePrivateDeviceItem } from '@lobechat/types';
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { deriveOwnDeviceLimitGateView, parseConnectModalParam } from './ownDeviceLimitGateView';

const makeDevice = (overrides: Partial<DeviceListItem>): DeviceListItem =>
  ({
    channels: [],
    deviceId: 'dev-1',
    friendlyName: 'MacBook Pro',
    hostname: 'macbook',
    identitySource: 'machine-id',
    platform: 'darwin',
    registered: true,
    scope: 'personal',
    ...overrides,
  }) as DeviceListItem;

describe('deriveOwnDeviceLimitGateView', () => {
  it('excludes managed cloud devices and devices from the other scope', () => {
    const view = deriveOwnDeviceLimitGateView({
      allDevices: [
        makeDevice({ deviceId: 'p-1', scope: 'personal' }),
        makeDevice({ deviceId: 'p-2', scope: 'personal' }),
        makeDevice({
          deviceId: 'cloud-1',
          identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
          scope: 'personal',
        }),
        makeDevice({ deviceId: 'ws-1', scope: 'workspace' }),
      ],
      count: 2,
      limit: 2,
      scope: 'personal',
    });

    expect(view.ownDevices.map((d) => d.deviceId)).toEqual(['p-1', 'p-2']);
    expect(view.isOverLimit).toBe(false);
    expect(view.removeCount).toBe(1);
    expect(view.hiddenWorkspaceDevices).toBe(0);
    expect(view.titleKey).toBe('devices.ownQuota.gate.title');
    expect(view.descKey).toBe('devices.ownQuota.gate.desc');
    expect(view.removeHeadingKey).toBe('devices.ownQuota.gate.removeHeading');
  });

  it('computes the exact removals needed when grandfathered devices exceed the cap', () => {
    const view = deriveOwnDeviceLimitGateView({
      allDevices: [
        makeDevice({ deviceId: 'p-1' }),
        makeDevice({ deviceId: 'p-2' }),
        makeDevice({ deviceId: 'p-3' }),
        makeDevice({ deviceId: 'p-4' }),
      ],
      count: 4,
      limit: 2,
      scope: 'personal',
    });

    expect(view.isOverLimit).toBe(true);
    expect(view.removeCount).toBe(3);
    expect(view.descKey).toBe('devices.ownQuota.gate.overDesc');
    expect(view.removeHeadingKey).toBe('devices.ownQuota.gate.removeManyHeading');
  });

  it('counts hidden private workspace devices when pool count exceeds visible rows', () => {
    const view = deriveOwnDeviceLimitGateView({
      allDevices: [makeDevice({ deviceId: 'ws-1', scope: 'workspace', visibility: 'public' })],
      count: 3,
      limit: 3,
      scope: 'workspace',
    });

    expect(view.titleKey).toBe('devices.ownQuota.gate.workspaceTitle');
    expect(view.descKey).toBe('devices.ownQuota.gate.workspaceDesc');
    expect(view.hiddenWorkspaceDevices).toBe(2);
  });

  it('surfaces admin redacted own private devices and subtracts them from hidden count', () => {
    const privateDevices: WorkspacePrivateDeviceItem[] = [
      {
        enroller: { avatar: null, fullName: 'Alice', userId: 'u1', username: 'alice' },
        id: 'p-own-1',
        isManaged: false,
        lastSeen: '2026-12-20T00:00:00.000Z',
        online: false,
        platform: 'darwin',
      },
      {
        enroller: { avatar: null, fullName: 'Bob', userId: 'u2', username: 'bob' },
        id: 'p-cloud-1',
        isManaged: true,
        lastSeen: '2026-12-20T00:00:00.000Z',
        online: false,
        platform: 'linux',
      },
    ];

    const view = deriveOwnDeviceLimitGateView({
      allDevices: [makeDevice({ deviceId: 'ws-1', scope: 'workspace', visibility: 'public' })],
      count: 2,
      limit: 2,
      privateDevices,
      scope: 'workspace',
    });

    expect(view.privateOwnDevices.map((d) => d.id)).toEqual(['p-own-1']);
    expect(view.hiddenWorkspaceDevices).toBe(0);
  });
});

describe('parseConnectModalParam', () => {
  it('returns closed when absent', () => {
    expect(parseConnectModalParam(null)).toEqual({ open: false });
    expect(parseConnectModalParam('')).toEqual({ open: false });
  });

  it('opens with optional tab when specified', () => {
    expect(parseConnectModalParam('1')).toEqual({ open: true });
    expect(parseConnectModalParam('cli')).toEqual({ initialTab: 'cli', open: true });
    expect(parseConnectModalParam('desktop')).toEqual({ initialTab: 'desktop', open: true });
  });
});
