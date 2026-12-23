import type { DeviceListItem, LobeAgentAgencyConfig } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentDefaultWorkingDirectory } from './useAgentDefaultWorkingDirectory';

const testState = vi.hoisted(() => ({
  agentMap: {} as Record<
    string,
    { agencyConfig?: LobeAgentAgencyConfig; workspaceId?: string | null }
  >,
  canEdit: true,
  currentDeviceId: 'mac-1' as string | undefined,
  devices: [] as DeviceListItem[],
  isConfirmed: true,
  isDesktop: true,
  localAgentWorkingDirectoryMap: {} as Record<string, string>,
  resolveGatewayDeviceId: vi.fn<() => Promise<string | undefined>>(),
  updateAgentConfigById: vi.fn(),
  updateAgentRuntimeEnvConfigById: vi.fn(),
  updateDeviceCwd: vi.fn(),
}));

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get isDesktop() {
    return testState.isDesktop;
  },
}));

vi.mock('@/features/ChatInput/ControlBar/useMigrateDeviceRecents', () => ({
  useMigrateDeviceRecents: () => undefined,
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => ({ allowed: testState.canEdit }),
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      agentMap: testState.agentMap,
      localAgentWorkingDirectoryMap: testState.localAgentWorkingDirectoryMap,
      updateAgentConfigById: testState.updateAgentConfigById,
      updateAgentRuntimeEnvConfigById: testState.updateAgentRuntimeEnvConfigById,
    }),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgencyConfigById: (id: string) => (s: { agentMap: typeof testState.agentMap }) =>
      s.agentMap[id]?.agencyConfig,
  },
}));

vi.mock('@/store/device', () => ({
  useDeviceList: () => ({
    data: testState.devices,
    isConfirmed: testState.isConfirmed,
  }),
  useDeviceStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      updateDeviceCwd: testState.updateDeviceCwd,
    }),
}));

vi.mock('@/store/electron', () => ({
  getElectronStoreState: () => ({
    resolveGatewayDeviceId: testState.resolveGatewayDeviceId,
  }),
  useElectronStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      gatewayDeviceInfo: testState.currentDeviceId
        ? { deviceId: testState.currentDeviceId }
        : undefined,
    }),
}));

describe('useAgentDefaultWorkingDirectory', () => {
  beforeEach(() => {
    testState.agentMap = {
      'agent-1': {
        agencyConfig: {
          heterogeneousProvider: { type: 'antigravity' },
        },
      },
    };
    testState.canEdit = true;
    testState.currentDeviceId = 'mac-1';
    testState.devices = [
      {
        channels: [],
        defaultCwd: null,
        deviceId: 'mac-1',
        enroller: null,
        friendlyName: null,
        hostname: 'mac',
        identitySource: 'machine-id',
        lastSeen: '2026-12-21T00:00:00.000Z',
        online: true,
        platform: 'darwin',
        registered: true,
        scope: 'personal',
        visibility: 'private',
        workingDirs: [],
      },
    ];
    testState.isConfirmed = true;
    testState.isDesktop = true;
    testState.localAgentWorkingDirectoryMap = {};
    testState.resolveGatewayDeviceId.mockReset().mockResolvedValue(undefined);
    testState.updateAgentConfigById.mockReset().mockResolvedValue(undefined);
    testState.updateAgentRuntimeEnvConfigById.mockReset().mockResolvedValue(undefined);
    testState.updateDeviceCwd.mockReset().mockResolvedValue(undefined);
  });

  it('persists a picked directory into workingDirByDevice and device recents', async () => {
    const { result } = renderHook(() =>
      useAgentDefaultWorkingDirectory({
        agentId: 'agent-1',
        isPending: false,
        isSelectable: true,
        target: 'local',
      }),
    );

    await act(async () => {
      await result.current.commit({
        environmentId: 'env-1',
        path: '  /Users/me/lobehub  ',
        repoType: 'github',
      });
    });

    expect(testState.updateDeviceCwd).toHaveBeenCalledWith(
      'mac-1',
      { environmentId: 'env-1', path: '/Users/me/lobehub', repoType: 'github' },
      { setDefault: false },
    );
    expect(testState.updateAgentConfigById).toHaveBeenCalledWith(
      'agent-1',
      {
        agencyConfig: {
          workingDirByDevice: {
            'mac-1': { environmentId: 'env-1', path: '/Users/me/lobehub', repoType: 'github' },
          },
        },
      },
      { replaceWorkingDirDeviceIds: ['mac-1'] },
    );
    expect(testState.updateAgentRuntimeEnvConfigById).not.toHaveBeenCalled();
  });

  it('routes workspace agent local picks to the personal slot without touching shared workingDirByDevice', async () => {
    testState.agentMap['agent-1'] = {
      agencyConfig: {
        heterogeneousProvider: { type: 'claude-code' },
      },
      workspaceId: 'ws-1',
    };

    const { result } = renderHook(() =>
      useAgentDefaultWorkingDirectory({
        agentId: 'agent-1',
        executionScope: 'self',
        isPending: false,
        isSelectable: true,
        target: 'local',
      }),
    );

    await act(async () => {
      await result.current.commit({
        git: { activeWorktree: '/Users/me/.lobehub/worktrees/branch-1' },
        path: '/Users/me/repo',
      });
    });

    expect(testState.updateDeviceCwd).toHaveBeenCalledWith(
      'mac-1',
      {
        git: { activeWorktree: '/Users/me/.lobehub/worktrees/branch-1' },
        path: '/Users/me/repo',
      },
      { setDefault: false },
    );
    expect(testState.updateAgentRuntimeEnvConfigById).toHaveBeenCalledWith('agent-1', {
      workingDirectory: '/Users/me/repo',
    });
    expect(testState.updateAgentConfigById).not.toHaveBeenCalled();
  });

  it('falls back to local runtime storage on desktop when signed out without a gateway deviceId', async () => {
    testState.currentDeviceId = undefined;
    testState.devices = [];

    const { result } = renderHook(() =>
      useAgentDefaultWorkingDirectory({
        agentId: 'agent-1',
        isPending: false,
        isSelectable: true,
        target: 'local',
      }),
    );

    await act(async () => {
      await result.current.commit({ path: '/Users/me/offline-project' });
    });

    expect(testState.resolveGatewayDeviceId).toHaveBeenCalledOnce();
    expect(testState.updateDeviceCwd).not.toHaveBeenCalled();
    expect(testState.updateAgentRuntimeEnvConfigById).toHaveBeenCalledWith('agent-1', {
      workingDirectory: '/Users/me/offline-project',
    });
  });

  it('clears both workingDirByDevice and legacy localStorage entry for a personal local target', async () => {
    testState.agentMap['agent-1'] = {
      agencyConfig: {
        workingDirByDevice: { 'mac-1': '/Users/me/new-dir' },
      },
    };
    testState.localAgentWorkingDirectoryMap['agent-1'] = '/Users/me/legacy-dir';

    const { result } = renderHook(() =>
      useAgentDefaultWorkingDirectory({
        agentId: 'agent-1',
        isPending: false,
        isSelectable: true,
        target: 'local',
      }),
    );

    await act(async () => {
      await result.current.clear();
    });

    expect(testState.updateAgentConfigById).toHaveBeenCalledWith(
      'agent-1',
      { agencyConfig: { workingDirByDevice: { 'mac-1': undefined } } },
      { replaceWorkingDirDeviceIds: ['mac-1'] },
    );
    expect(testState.updateAgentRuntimeEnvConfigById).toHaveBeenCalledWith('agent-1', {
      workingDirectory: undefined,
    });
  });
});
