import type { DeviceListItem, WorkspacePrivateDeviceItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  matchesDeviceSearch,
  matchesPrivateDeviceSearch,
  normalizeDeviceSearch,
} from './deviceSearch';

const device = (overrides: Partial<DeviceListItem> = {}) =>
  ({
    architecture: 'arm64',
    deviceId: 'dev-1',
    enroller: { avatar: null, fullName: 'Ada Lovelace', userId: 'u1', username: 'ada' },
    friendlyName: 'Studio Mac',
    hostname: 'ada-mbp.local',
    metadata: null,
    platform: 'darwin',
    ...overrides,
  }) as DeviceListItem;

describe('matchesDeviceSearch', () => {
  it('matches every device when the keyword is empty or blank', () => {
    expect(matchesDeviceSearch(device(), '')).toBe(true);
    expect(matchesDeviceSearch(device(), '   ')).toBe(true);
  });

  it('matches the device name, ignoring case and surrounding spaces', () => {
    expect(matchesDeviceSearch(device(), 'studio')).toBe(true);
    expect(matchesDeviceSearch(device(), '  STUDIO mac ')).toBe(true);
  });

  it('matches the hostname even when the device has a name', () => {
    expect(matchesDeviceSearch(device(), 'MBP.LOCAL')).toBe(true);
  });

  it('matches the OS line and the enroller', () => {
    expect(matchesDeviceSearch(device(), 'macos')).toBe(true);
    expect(matchesDeviceSearch(device({ platform: 'linux' }), 'linux')).toBe(true);
    expect(matchesDeviceSearch(device(), 'lovelace')).toBe(true);
    expect(matchesDeviceSearch(device(), 'ada')).toBe(true);
  });

  it('falls back to the device id only when the card shows it as the name', () => {
    expect(matchesDeviceSearch(device(), 'dev-1')).toBe(false);
    expect(matchesDeviceSearch(device({ friendlyName: null, hostname: null }), 'dev-1')).toBe(true);
  });

  it('does not match an unrelated keyword', () => {
    expect(matchesDeviceSearch(device({ enroller: null }), 'windows')).toBe(false);
  });
});

describe('normalizeDeviceSearch', () => {
  it('trims and lower-cases the keyword', () => {
    expect(normalizeDeviceSearch('  Mac ')).toBe('mac');
  });
});

describe('matchesPrivateDeviceSearch', () => {
  const privateDevice: WorkspacePrivateDeviceItem = {
    enroller: { avatar: null, fullName: 'Grace Hopper', userId: 'u2', username: 'grace' },
    id: '11111111-1111-4111-8111-111111111111',
    isManaged: false,
    lastSeen: '2026-12-20T00:00:00.000Z',
    online: false,
    platform: 'darwin',
  };

  it('matches enroller name, username, and coarse platform only', () => {
    expect(matchesPrivateDeviceSearch(privateDevice, '')).toBe(true);
    expect(matchesPrivateDeviceSearch(privateDevice, 'hopper')).toBe(true);
    expect(matchesPrivateDeviceSearch(privateDevice, 'GRACE')).toBe(true);
    expect(matchesPrivateDeviceSearch(privateDevice, 'macos')).toBe(true);
    expect(matchesPrivateDeviceSearch(privateDevice, '11111111')).toBe(false);
    expect(matchesPrivateDeviceSearch(privateDevice, 'linux')).toBe(false);
  });
});
