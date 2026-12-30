import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  canOfferDeviceShare,
  getDeviceCardViewState,
  removeConfirmDescKey,
} from './deviceCardActions';

const connected = {
  identitySource: 'machine-id',
  registered: true,
  scope: 'personal' as const,
};
const managed = { ...connected, identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE };

describe('canOfferDeviceShare', () => {
  it('offers sharing for a registered personal device the user connected', () => {
    expect(canOfferDeviceShare(connected)).toBe(true);
  });

  // Regression: the card offered "Share to Workspace" on a managed cloud
  // device, which the server always refuses.
  it('never offers sharing for a managed cloud device', () => {
    expect(canOfferDeviceShare(managed)).toBe(false);
  });

  it('never offers sharing for a workspace or unregistered row', () => {
    expect(canOfferDeviceShare({ ...connected, scope: 'workspace' })).toBe(false);
    expect(canOfferDeviceShare({ ...connected, registered: false })).toBe(false);
  });
});

describe('removeConfirmDescKey', () => {
  // Regression: removing a managed cloud device said it could register again,
  // but the removal deletes it.
  it('warns that removing a managed cloud device deletes it', () => {
    expect(removeConfirmDescKey(managed)).toBe('devices.managed.remove.confirmDesc');
  });

  it('keeps the reconnect wording for a connected device', () => {
    expect(removeConfirmDescKey(connected)).toBe('devices.remove.confirmDesc');
  });
});

describe('getDeviceCardViewState', () => {
  it('omits a duplicate hostname column when friendlyName is unset or equals hostname', () => {
    const view = getDeviceCardViewState({
      device: {
        deviceId: 'dev-1',
        friendlyName: null,
        hostname: 'studio-mac-mini',
        identitySource: 'machine-id',
      },
      managedStatus: null,
      online: true,
      usageLoading: false,
    });

    expect(view).toEqual({
      displayName: 'studio-mac-mini',
      hasDistinctHostname: false,
      healthVariant: 'meters',
      runningTopicsReachable: true,
    });
  });

  it('keeps the separate hostname column when friendlyName differs from hostname', () => {
    const view = getDeviceCardViewState({
      device: {
        deviceId: 'dev-1',
        friendlyName: 'Studio Mac mini',
        hostname: 'studio-mac-mini',
        identitySource: 'machine-id',
      },
      managedStatus: null,
      online: true,
      usageLoading: false,
    });

    expect(view.displayName).toBe('Studio Mac mini');
    expect(view.hasDistinctHostname).toBe(true);
  });

  it('switches to offline notice and unreachable topics when an own device is offline', () => {
    const view = getDeviceCardViewState({
      device: {
        deviceId: 'dev-2',
        friendlyName: null,
        hostname: 'office-macbook-air',
        identitySource: 'machine-id',
      },
      managedStatus: null,
      online: false,
      usageLoading: false,
    });

    expect(view.healthVariant).toBe('offline');
    expect(view.runningTopicsReachable).toBe(false);
  });

  it('shows sleeping notice for suspended or phase-unknown managed cloud devices and loading while presence is unconfirmed', () => {
    const sleeping = getDeviceCardViewState({
      device: {
        deviceId: 'cloud-1',
        friendlyName: 'Cloud Host',
        hostname: 'cloud-1',
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      },
      managedStatus: 'sleeping',
      online: false,
      usageLoading: false,
    });
    expect(sleeping.healthVariant).toBe('sleeping');

    const unknownPhaseManaged = getDeviceCardViewState({
      device: {
        deviceId: 'cloud-2',
        friendlyName: 'Cloud Host 2',
        hostname: 'cloud-2',
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      },
      managedStatus: null,
      online: false,
      usageLoading: false,
    });
    expect(unknownPhaseManaged.healthVariant).toBe('sleeping');

    const confirming = getDeviceCardViewState({
      device: {
        deviceId: 'dev-3',
        friendlyName: null,
        hostname: 'office-laptop',
        identitySource: 'machine-id',
        onlineUnknown: true,
      },
      managedStatus: null,
      online: false,
      usageLoading: false,
    });
    expect(confirming.healthVariant).toBe('loading');
    expect(confirming.runningTopicsReachable).toBe(true);
  });
});
