import type { DeviceMetricSample } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readDeviceLoads } from '.';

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
  countRunningByDevice.mockResolvedValue(new Map([['ws1/mac', 3]]));
});

describe('readDeviceLoads', () => {
  it('judges a machine by its load, however many runs it carries', async () => {
    countRunningByDevice.mockResolvedValue(new Map([['ws1/mac', 20]]));
    queryDeviceMetrics.mockResolvedValue([sample(99), sample(7)]);
    expect(
      await readDeviceLoads({} as any, scope, [{ deviceId: 'mac', workspaceId: 'ws1' }]),
    ).toMatchObject([
      { cpuPercent: 61, loadPercent: 50, memoryPercent: 50, runs: 20, state: 'idle' },
    ]);
  });

  it('keeps a personal and a workspace device with the same id apart', async () => {
    queryDeviceMetrics.mockImplementation(async ({ workspaceId }) => [
      sample(workspaceId ? 40 : 1),
    ]);
    expect(
      await readDeviceLoads({} as any, scope, [
        { deviceId: 'mac' },
        { deviceId: 'mac', workspaceId: 'ws1' },
      ]),
    ).toMatchObject([
      { runs: 0, state: 'idle' },
      { runs: 3, state: 'overloaded', workspaceId: 'ws1' },
    ]);
  });

  it.each([
    ['old', [sample(1, 20)]],
    ['missing', []],
  ])('never calls a machine idle on an %s reading', async (_name, samples) => {
    queryDeviceMetrics.mockResolvedValue(samples);
    expect(await readDeviceLoads({} as any, scope, [{ deviceId: 'mac' }])).toMatchObject([
      { loadPercent: null, state: 'unknown' },
    ]);
  });
});
