import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type ToolExecutionContext } from '../../types';

const mocks = vi.hoisted(() => ({
  findTopic: vi.fn(),
  getRunSelectableDevices: vi.fn(),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { queryDeviceList: vi.fn().mockResolvedValue([]) },
}));

vi.mock('@/server/services/deviceGateway/scopedDevices', () => ({
  getRunSelectableDevices: mocks.getRunSelectableDevices,
  getScopedOnlineDevices: mocks.getRunSelectableDevices,
}));

vi.mock('@/server/services/deviceGateway/managedDeviceWake', () => ({
  startManagedDeviceForActivation: vi.fn(),
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn().mockImplementation(function () {
    return { findById: mocks.findTopic };
  }),
}));

const { remoteDeviceRuntime } = await import('../remoteDevice');

const WORKTREE = '/Users/me/repo-wt-release';
const mac = {
  deviceId: 'mac-1',
  hostname: 'Mac',
  lastSeen: '2026-12-21T00:00:00.000Z',
  online: true,
  platform: 'darwin',
};
const context: ToolExecutionContext = {
  serverDB: {} as any,
  toolManifestMap: {},
  topicId: 'tpc_1',
  userId: 'user-1',
};

const pinnedTopic = (boundDeviceId?: string) => ({
  id: 'tpc_1',
  metadata: {
    ...(boundDeviceId && { boundDeviceId }),
    workingDirectory: WORKTREE,
    workingDirectoryConfig: { git: { activeWorktree: WORKTREE }, path: '/Users/me/repo' },
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRunSelectableDevices.mockResolvedValue([mac, { ...mac, deviceId: 'mac-2' }]);
});

describe('remoteDeviceRuntime.activateDevice — topic working directory', () => {
  it("carries the topic's directory when the device is the one the topic is bound to", async () => {
    mocks.findTopic.mockResolvedValue(pinnedTopic('mac-1'));

    const runtime = remoteDeviceRuntime.factory(context) as any;
    const result = await runtime.activateDevice({ deviceId: 'mac-1' });

    expect(result.success).toBe(true);
    expect(result.state.metadata).toEqual({
      activeDeviceId: 'mac-1',
      deviceSystemInfo: { workingDirectory: WORKTREE },
    });
  });

  it("does not give another machine the topic's directory", async () => {
    mocks.findTopic.mockResolvedValue(pinnedTopic('mac-1'));

    const runtime = remoteDeviceRuntime.factory(context) as any;
    const result = await runtime.activateDevice({ deviceId: 'mac-2' });

    expect(result.state.metadata).toEqual({ activeDeviceId: 'mac-2' });
  });

  it('activates as before when the topic has no directory or cannot be read', async () => {
    mocks.findTopic.mockResolvedValueOnce({ id: 'tpc_1', metadata: {} });
    const runtime = remoteDeviceRuntime.factory(context) as any;
    expect((await runtime.activateDevice({ deviceId: 'mac-1' })).state.metadata).toEqual({
      activeDeviceId: 'mac-1',
    });

    mocks.findTopic.mockRejectedValueOnce(new Error('db down'));
    const result = await runtime.activateDevice({ deviceId: 'mac-1' });
    expect(result.success).toBe(true);
    expect(result.state.metadata).toEqual({ activeDeviceId: 'mac-1' });
  });

  it('leaves a failed activation untouched', async () => {
    mocks.findTopic.mockResolvedValue(pinnedTopic('mac-1'));

    const runtime = remoteDeviceRuntime.factory(context) as any;
    const result = await runtime.activateDevice({ deviceId: 'gone' });

    expect(result.success).toBe(false);
    expect(mocks.findTopic).not.toHaveBeenCalled();
  });
});
