import { describe, expect, it } from 'vitest';

import { parseSimctlDevices } from '../simulators';

const listing = {
  devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-27-2': [
      { isAvailable: true, name: 'iPhone 17 Pro', state: 'Booted', udid: 'A' },
      { isAvailable: true, name: 'iPad Air', state: 'Shutdown', udid: 'B' },
      { isAvailable: false, name: 'Broken', state: 'Shutdown', udid: 'C' },
    ],
    'com.apple.CoreSimulator.SimRuntime.watchOS-27-2': [
      { isAvailable: true, name: 'Apple Watch', state: 'Booted', udid: 'D' },
    ],
    'com.apple.CoreSimulator.SimRuntime.iOS-26-0': [
      { isAvailable: true, name: 'iPhone 16', state: 'Booting', udid: 'E' },
    ],
  },
};

describe('parseSimctlDevices', () => {
  it('lists available iOS Simulators, booted first, with a readable runtime', () => {
    expect(parseSimctlDevices(JSON.stringify(listing))).toEqual([
      { name: 'iPhone 17 Pro', runtime: 'iOS 27.2', state: 'booted', udid: 'A' },
      { name: 'iPhone 16', runtime: 'iOS 26.0', state: 'booting', udid: 'E' },
      { name: 'iPad Air', runtime: 'iOS 27.2', state: 'shutdown', udid: 'B' },
    ]);
  });

  it('returns nothing for output it cannot read', () => {
    expect(parseSimctlDevices('not json')).toEqual([]);
    expect(parseSimctlDevices('{}')).toEqual([]);
  });
});
