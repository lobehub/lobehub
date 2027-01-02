import {
  DEVICE_STREAMING_METADATA_KEY,
  DEVICE_TERMINAL_METADATA_KEY,
  type DeviceListItem,
  MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
} from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import type { DeviceState } from './initialState';
import {
  canHostStream,
  canHostTerminal,
  canSelectTerminalTarget,
  deviceSelectors,
} from './selectors';

const device = (overrides: Partial<DeviceListItem>): DeviceListItem =>
  ({ channels: [], deviceId: 'dev-1', lastSeen: '', online: true, ...overrides }) as DeviceListItem;

const channel = (name: string | null) => ({
  channel: name,
  connectedAt: '',
  hostname: null,
  platform: null,
});

const state = (devices: DeviceListItem[]) =>
  ({ deviceListMap: { all: devices } }) as unknown as DeviceState;

describe('canHostTerminal', () => {
  it('accepts a live CLI connection, including its suffixed variants', () => {
    expect(canHostTerminal(device({ channels: [channel('cli')] }))).toBe(true);
    expect(canHostTerminal(device({ channels: [channel('cli-dev')] }))).toBe(true);
  });

  it('rejects an offline row even when it was last seen on a CLI channel', () => {
    expect(canHostTerminal(device({ channels: [channel('cli')], online: false }))).toBe(false);
  });

  it('rejects a device whose live connections are all from a desktop without terminal support', () => {
    // An older desktop answers terminal RPCs with a refusal.
    expect(canHostTerminal(device({ channels: [channel('desktop')] }))).toBe(false);
    expect(canHostTerminal(device({ channels: [channel('desktop-dev')] }))).toBe(false);
  });

  it('accepts a desktop connection whose app reports terminal support', () => {
    const metadata = { appVersion: '2.4.0', [DEVICE_TERMINAL_METADATA_KEY]: '1' };
    expect(canHostTerminal(device({ channels: [channel('desktop')], metadata }))).toBe(true);
    expect(canHostTerminal(device({ channels: [channel('desktop-dev')], metadata }))).toBe(true);
    expect(
      canHostTerminal(device({ channels: [channel('desktop')], metadata, online: false })),
    ).toBe(false);
  });

  it('rejects connections of an unknown kind', () => {
    expect(canHostTerminal(device({ channels: [channel('mobile'), channel(null)] }))).toBe(false);
  });

  it('treats a live row that reports no connections as unknown, not unusable', () => {
    // A gateway older than the connections field leaves this empty on live rows;
    // hiding the terminal from those deployments would be a regression.
    expect(canHostTerminal(device({ channels: [] }))).toBe(true);
  });
});

describe('canSelectTerminalTarget', () => {
  const cloud = (overrides: Partial<DeviceListItem> = {}) =>
    device({
      channels: [],
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      online: false,
      ...overrides,
    });

  it('accepts a sleeping managed cloud device that can wake on demand', () => {
    expect(canSelectTerminalTarget(cloud({ managedPhase: 'suspended' }))).toBe(true);
    expect(canSelectTerminalTarget(cloud({ managedPhase: 'waking' }))).toBe(true);
    expect(canSelectTerminalTarget(cloud())).toBe(true);
  });

  it('rejects a managed cloud device in an unwakeable phase or an ordinary offline device', () => {
    expect(canSelectTerminalTarget(cloud({ managedPhase: 'failed' }))).toBe(false);
    expect(canSelectTerminalTarget(cloud({ managedPhase: 'deleting' }))).toBe(false);
    expect(canSelectTerminalTarget(device({ channels: [channel('cli')], online: false }))).toBe(
      false,
    );
  });
});

describe('canHostStream', () => {
  const metadata = { [DEVICE_STREAMING_METADATA_KEY]: '1' };
  const mac = (overrides: Partial<DeviceListItem> = {}) =>
    device({ channels: [channel('desktop')], metadata, scope: 'personal', ...overrides });

  it('accepts a personal device online through a desktop that publishes streams', () => {
    expect(canHostStream(mac())).toBe(true);
    expect(canHostStream(mac({ channels: [channel('cli'), channel('desktop-dev')] }))).toBe(true);
  });

  it('rejects a desktop that did not report streaming, such as Windows or an older app', () => {
    expect(canHostStream(mac({ metadata: { appVersion: '2.4.0' } }))).toBe(false);
    expect(canHostStream(mac({ metadata: null }))).toBe(false);
  });

  it('rejects an offline device, one reached only by the CLI, and a workspace device', () => {
    expect(canHostStream(mac({ online: false }))).toBe(false);
    expect(canHostStream(mac({ channels: [channel('cli')] }))).toBe(false);
    // A live row without connections is unknown for the terminal, but a stream needs the desktop.
    expect(canHostStream(mac({ channels: [] }))).toBe(false);
    expect(canHostStream(mac({ scope: 'workspace' }))).toBe(false);
  });
});

describe('deviceSelectors.hasTerminalTarget', () => {
  it('is true when any device can host a shell', () => {
    const devices = [
      device({ channels: [channel('desktop')] }),
      device({ channels: [channel('cli')] }),
    ];
    expect(deviceSelectors.hasTerminalTarget(state(devices))).toBe(true);
  });

  it('is true when only a sleeping wakeable managed cloud device is present', () => {
    const devices = [
      device({
        channels: [],
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        managedPhase: 'suspended',
        online: false,
      }),
    ];
    expect(deviceSelectors.hasTerminalTarget(state(devices))).toBe(true);
  });

  it('is false when every device is offline, desktop-only, or unwakeable cloud', () => {
    const devices = [
      device({ channels: [channel('cli')], online: false }),
      device({ channels: [channel('desktop')] }),
      device({
        channels: [],
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        managedPhase: 'failed',
        online: false,
      }),
    ];
    expect(deviceSelectors.hasTerminalTarget(state(devices))).toBe(false);
    expect(deviceSelectors.hasTerminalTarget(state([]))).toBe(false);
  });
});

describe('deviceSelectors.isDeviceKnownOffline', () => {
  it('returns false when deviceId is undefined or missing from store', () => {
    expect(deviceSelectors.isDeviceKnownOffline(undefined)(state([]))).toBe(false);
    expect(
      deviceSelectors.isDeviceKnownOffline('missing')(state([device({ deviceId: 'dev-1' })])),
    ).toBe(false);
  });

  it('returns false when presence is unknown (hydrated from persistence)', () => {
    expect(
      deviceSelectors.isDeviceKnownOffline('dev-1')(
        state([device({ deviceId: 'dev-1', online: false, onlineUnknown: true })]),
      ),
    ).toBe(false);
  });

  it('returns false when device is online', () => {
    expect(
      deviceSelectors.isDeviceKnownOffline('dev-1')(
        state([device({ deviceId: 'dev-1', online: true })]),
      ),
    ).toBe(false);
  });

  it('returns true only when device is confirmed offline', () => {
    expect(
      deviceSelectors.isDeviceKnownOffline('dev-1')(
        state([device({ deviceId: 'dev-1', online: false, onlineUnknown: false })]),
      ),
    ).toBe(true);
    expect(
      deviceSelectors.isDeviceKnownOffline('dev-1')(
        state([device({ deviceId: 'dev-1', online: false })]),
      ),
    ).toBe(true);
  });
});
