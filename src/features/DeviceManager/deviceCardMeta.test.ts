import { describe, expect, it } from 'vitest';

import { deviceMetaParts, pinCurrentDevice, shouldOfferRemoteApp } from './deviceCardMeta';

const mac = {
  hostname: 'MacBook-Air.local',
  identitySource: 'machine-id',
  metadata: null,
  platform: 'darwin',
};
const cloud = {
  ...mac,
  hostname: 'lobe-cm-1',
  identitySource: 'managed-cloud-device',
  platform: 'linux',
};

describe('deviceMetaParts', () => {
  it('names the OS without its architecture', () => {
    expect(deviceMetaParts({ device: mac, hasDistinctHostname: false })).toEqual(['macOS']);
  });

  it('adds the hostname only when the card is titled by another name, and the id fragment', () => {
    expect(
      deviceMetaParts({ device: mac, hasDistinctHostname: true, idFragment: '43e289' }),
    ).toEqual(['macOS', 'MacBook-Air.local', '#43e289']);
  });

  it("shows a cloud machine's size instead of its hostname", () => {
    expect(
      deviceMetaParts({ device: cloud, hasDistinctHostname: true, managedSpecLabel: '8 GiB' }),
    ).toEqual(['Linux', '8 GiB']);
  });
});

describe('shouldOfferRemoteApp', () => {
  const devices = [
    { deviceId: 'this', identitySource: 'machine-id', platform: 'darwin' },
    { deviceId: 'cm', identitySource: 'managed-cloud-device', platform: 'linux' },
  ];

  it('needs another computer of the account besides this one and its cloud machines', () => {
    const base = { available: true, currentDeviceId: 'this', scope: 'personal' as const };
    expect(shouldOfferRemoteApp({ ...base, devices })).toBe(false);
    expect(
      shouldOfferRemoteApp({
        ...base,
        devices: [...devices, { deviceId: 'pc', identitySource: 'machine-id', platform: 'win32' }],
      }),
    ).toBe(true);
  });

  it('stays out of builds without the app and of workspace lists', () => {
    const other = [{ deviceId: 'pc', identitySource: 'machine-id', platform: 'win32' }];
    expect(shouldOfferRemoteApp({ available: false, devices: other, scope: 'personal' })).toBe(
      false,
    );
    expect(shouldOfferRemoteApp({ available: true, devices: other, scope: 'workspace' })).toBe(
      false,
    );
  });
});

describe('pinCurrentDevice', () => {
  const list = [{ deviceId: 'a' }, { deviceId: 'b' }, { deviceId: 'c' }];

  it('moves this device to the front and keeps the rest in order', () => {
    expect(pinCurrentDevice(list, 'c').map((d) => d.deviceId)).toEqual(['c', 'a', 'b']);
  });

  it('leaves the list alone when this device is first, absent or unknown', () => {
    expect(pinCurrentDevice(list, 'a')).toBe(list);
    expect(pinCurrentDevice(list, 'x')).toBe(list);
    expect(pinCurrentDevice(list)).toBe(list);
  });
});
