import type { DeviceListItem } from '@lobechat/types';
import { DEVICE_STREAMING_METADATA_KEY } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { isRemoteViewAvailable } from './remoteViewVisibility';

const mac = {
  channels: [{ channel: 'desktop', connectedAt: '', hostname: null, platform: null }],
  deviceId: 'mac-2',
  lastSeen: '',
  metadata: { [DEVICE_STREAMING_METADATA_KEY]: '1' },
  online: true,
  scope: 'personal',
} as unknown as DeviceListItem;

const base = { currentDeviceId: 'mac-1', device: mac, isDesktop: true, labEnabled: true };

describe('isRemoteViewAvailable', () => {
  it('offers another streamable Mac when the lab is on in the desktop app', () => {
    expect(isRemoteViewAvailable(base)).toBe(true);
  });

  it('hides every entry while the device streaming lab is off', () => {
    expect(isRemoteViewAvailable({ ...base, labEnabled: false })).toBe(false);
  });

  it('never offers this Mac itself or a web viewer', () => {
    expect(isRemoteViewAvailable({ ...base, currentDeviceId: 'mac-2' })).toBe(false);
    expect(isRemoteViewAvailable({ ...base, isDesktop: false })).toBe(false);
  });
});
