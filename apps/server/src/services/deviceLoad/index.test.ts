import type { DeviceMetricSample } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readCarryingDevices, readDeviceLoads } from '.';

const { countRunningByDevice, queryDeviceMetrics } = vi.hoisted(() => ({
  countRunningByDevice: vi.fn(),
  queryDeviceMetrics: vi.fn(),
}));
vi.mock('@/database/models/agentOperationDeviceRuns', () => ({ countRunningByDevice }));
vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: { queryDeviceMetrics } }));

const sample = (load1: number, minutesAgo = 1): DeviceMetricSample => ({
  connected: true,
  cpuCount: 14,
  cpuPercent: 61.4,
  load1,
  load15: load1,
  load5: load1,
  memoryTotalBytes: 100,
  memoryUsedBytes: 50,
  observedAt: Date.now() - minutesAgo * 60_000,
});

const scope = { userId: 'u1', workspaceId: 'ws1' };

beforeEach(() => {
  vi.clearAllMocks();
  countRunningByDevice.mockResolvedValue(new Map([['mac', { runs: 3 }]]));
});

describe('readDeviceLoads', () => {
  it('puts the runs on a machine against its cap and its load against its cores', async () => {
    queryDeviceMetrics.mockResolvedValue([sample(99), sample(7)]);
    const loads = await readDeviceLoads({} as any, scope, [
      { deviceId: 'mac', workspaceId: 'ws1' },
    ]);
    expect(loads.get('mac')).toMatchObject({
      cap: 8,
      cpuPercent: 61,
      loadPercent: 50,
      memoryPercent: 50,
      runs: 3,
      state: 'idle',
    });
  });

  it('keeps the cap of a machine whose reading is old, but not the reading', async () => {
    queryDeviceMetrics.mockResolvedValue([sample(60, 20)]);
    const loads = await readDeviceLoads({} as any, scope, [{ deviceId: 'mac' }]);
    expect(loads.get('mac')).toMatchObject({ cap: 8, loadPercent: null, state: 'unknown' });
  });

  it('never calls a machine it could not read idle', async () => {
    queryDeviceMetrics.mockResolvedValue([]);
    const loads = await readDeviceLoads({} as any, scope, [{ deviceId: 'new' }]);
    expect(loads.get('new')).toMatchObject({ cap: null, runs: 0, state: 'unknown' });
  });
});

describe('readCarryingDevices', () => {
  it('reads each machine that carries runs in the pool it is connected in', async () => {
    countRunningByDevice.mockResolvedValue(
      new Map([
        ['mac', { runs: 8, workspaceId: 'ws1' }],
        ['mini', { runs: 3 }],
      ]),
    );
    queryDeviceMetrics.mockResolvedValue([sample(7)]);
    expect(await readCarryingDevices({} as any, scope)).toMatchObject([
      { cap: 8, deviceId: 'mac', runs: 8, state: 'full', workspaceId: 'ws1' },
      { cap: 8, deviceId: 'mini', runs: 3, state: 'idle', workspaceId: undefined },
    ]);
    expect(queryDeviceMetrics.mock.calls.map(([params]) => params.workspaceId)).toEqual([
      'ws1',
      undefined,
    ]);
  });
});
