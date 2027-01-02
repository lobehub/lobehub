import type { DeviceListItem } from '@lobechat/types';
import { DEVICE_REMOTE_CONTROL_METADATA_KEY, DEVICE_STREAMING_METADATA_KEY } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { isRemoteViewAvailable, remoteViewMode } from './remoteViewVisibility';

const mac = {
  channels: [{ channel: 'desktop', connectedAt: '', hostname: null, platform: null }],
  deviceId: 'mac-2',
  lastSeen: '',
  metadata: { [DEVICE_STREAMING_METADATA_KEY]: '1' },
  online: true,
  scope: 'personal',
} as unknown as DeviceListItem;

const base = {
  cloud: true,
  currentDeviceId: 'mac-1',
  device: mac,
  isDesktop: true,
  labEnabled: true,
};

describe('isRemoteViewAvailable', () => {
  it('offers another streamable Mac when the lab is on in the desktop app', () => {
    expect(isRemoteViewAvailable(base)).toBe(true);
  });

  it('hides every entry while the device streaming lab is off', () => {
    expect(isRemoteViewAvailable({ ...base, labEnabled: false })).toBe(false);
  });

  it('offers nothing on a self-hosted server, which has no remote view', () => {
    expect(remoteViewMode({ ...base, cloud: false })).toBeUndefined();
  });

  it('never offers this Mac itself or a web viewer', () => {
    expect(isRemoteViewAvailable({ ...base, currentDeviceId: 'mac-2' })).toBe(false);
    expect(isRemoteViewAvailable({ ...base, isDesktop: false })).toBe(false);
  });
});

describe('remoteViewMode', () => {
  const pc = {
    ...mac,
    deviceId: 'pc',
    metadata: { [DEVICE_REMOTE_CONTROL_METADATA_KEY]: 'off' },
  } as unknown as DeviceListItem;

  it('streams a device that publishes', () => {
    expect(remoteViewMode(base)).toBe('stream');
  });

  it('explains how to turn remote control on for a PC that supports it but has it off', () => {
    expect(remoteViewMode({ ...base, device: pc })).toBe('turnOn');
    expect(isRemoteViewAvailable({ ...base, device: pc })).toBe(false);
  });

  it('says another Windows user is at a PC that serves the one who turned it on', () => {
    const shared = { ...pc, metadata: { [DEVICE_REMOTE_CONTROL_METADATA_KEY]: 'otherUser' } };
    expect(remoteViewMode({ ...base, device: shared })).toBe('otherUser');
    expect(isRemoteViewAvailable({ ...base, device: shared })).toBe(false);
  });

  it('leaves the entry absent for an older LobeHub without the flag, or an offline PC', () => {
    expect(remoteViewMode({ ...base, device: { ...pc, metadata: {} } })).toBeUndefined();
    expect(remoteViewMode({ ...base, device: { ...pc, online: false } })).toBeUndefined();
  });

  it('keeps the guide behind the lab and away from this device and the web', () => {
    expect(remoteViewMode({ ...base, device: pc, labEnabled: false })).toBeUndefined();
    expect(remoteViewMode({ ...base, currentDeviceId: 'pc', device: pc })).toBeUndefined();
    expect(remoteViewMode({ ...base, device: pc, isDesktop: false })).toBeUndefined();
  });
});
