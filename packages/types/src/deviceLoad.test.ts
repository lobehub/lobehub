import { describe, expect, it } from 'vitest';

import { deviceLoadState, devicePoolKey } from './deviceLoad';

describe('deviceLoadState', () => {
  it.each([
    [{ cpuPercent: 40, loadPercent: 30, memoryPercent: 50 }, 'idle'],
    // A build that uses every core is not a machine out of room.
    [{ cpuPercent: 99, loadPercent: 90, memoryPercent: 50 }, 'idle'],
    [{ cpuPercent: 40, loadPercent: 120, memoryPercent: 50 }, 'busy'],
    [{ cpuPercent: 40, loadPercent: 30, memoryPercent: 85 }, 'busy'],
    [{ cpuPercent: 40, loadPercent: 240, memoryPercent: 50 }, 'overloaded'],
    [{ cpuPercent: 40, loadPercent: 30, memoryPercent: 97 }, 'overloaded'],
    // Windows reports no load average.
    [{ cpuPercent: 97, loadPercent: null, memoryPercent: 50 }, 'overloaded'],
    [{ cpuPercent: 20, loadPercent: null, memoryPercent: null }, 'idle'],
    // Without a reading it is never called idle, so nothing is moved onto it.
    [{ cpuPercent: null, loadPercent: null, memoryPercent: null }, 'unknown'],
  ] as const)('%o is %s', (load, state) => {
    expect(deviceLoadState(load)).toBe(state);
  });
});

describe('devicePoolKey', () => {
  it('tells a personal device from a workspace one with the same id', () => {
    expect(devicePoolKey({ deviceId: 'mac' })).not.toBe(
      devicePoolKey({ deviceId: 'mac', workspaceId: 'ws1' }),
    );
  });
});
