import { describe, expect, it } from 'vitest';

import { parseLaunchdSimPid, parseSimctlDevices } from '../simulators';

describe('parseLaunchdSimPid', () => {
  const ps = [
    '    1 /sbin/launchd',
    '34360 launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/AAAA-1/data/var/run/launchd_bootstrap.plist',
    '86197 launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/BBBB-2/data/var/run/launchd_bootstrap.plist',
    '90001 /usr/bin/grep launchd_sim /Devices/CCCC-3/',
  ].join('\n');

  it('finds the launchd_sim of that device only', () => {
    expect(parseLaunchdSimPid(ps, 'BBBB-2')).toBe(86197);
    expect(parseLaunchdSimPid(ps, 'AAAA-1')).toBe(34360);
    // A udid that is a prefix of another must not match it.
    expect(parseLaunchdSimPid(ps, 'BBBB')).toBeUndefined();
    // Another process naming the device is not its launchd_sim.
    expect(parseLaunchdSimPid(ps, 'CCCC-3')).toBeUndefined();
  });
});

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

  it('lists a device that has an iOS runtime of its own', () => {
    const devices = {
      'com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4': [
        { isAvailable: true, name: 'iPhone Duo', state: 'Booted', udid: 'F' },
      ],
    };
    expect(parseSimctlDevices(JSON.stringify({ devices }))).toEqual([
      { name: 'iPhone Duo', runtime: 'iOS 27.2', state: 'booted', udid: 'F' },
    ]);
  });

  it('returns nothing for output it cannot read', () => {
    expect(parseSimctlDevices('not json')).toEqual([]);
    expect(parseSimctlDevices('{}')).toEqual([]);
  });
});
