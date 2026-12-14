import type { DeviceListItem } from '@lobechat/types';
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { shouldShowConnectLocalHint } from './shouldShow';

const cloudMachine = {
  deviceId: 'cloud-1',
  identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  scope: 'personal',
} as unknown as DeviceListItem;
const laptop = { deviceId: 'mac-1', scope: 'personal' } as unknown as DeviceListItem;

const base = {
  devices: [cloudMachine],
  dismissed: false,
  isConfirmed: true,
  isDesktop: false,
  isHetero: true,
  isWorkspaceAgent: false,
};

describe('shouldShowConnectLocalHint', () => {
  it('shows on web when the only machine is a cloud one', () => {
    expect(shouldShowConnectLocalHint(base)).toBe(true);
  });

  it('shows on web with no machine at all', () => {
    expect(shouldShowConnectLocalHint({ ...base, devices: [] })).toBe(true);
  });

  it('hides once the user has a machine of their own', () => {
    expect(shouldShowConnectLocalHint({ ...base, devices: [cloudMachine, laptop] })).toBe(false);
  });

  it('waits for a server-confirmed list', () => {
    expect(shouldShowConnectLocalHint({ ...base, isConfirmed: false })).toBe(false);
  });

  it('hides on desktop, for plain agents, workspace agents and after dismissal', () => {
    expect(shouldShowConnectLocalHint({ ...base, isDesktop: true })).toBe(false);
    expect(shouldShowConnectLocalHint({ ...base, isHetero: false })).toBe(false);
    expect(shouldShowConnectLocalHint({ ...base, isWorkspaceAgent: true })).toBe(false);
    expect(shouldShowConnectLocalHint({ ...base, dismissed: true })).toBe(false);
  });
});
