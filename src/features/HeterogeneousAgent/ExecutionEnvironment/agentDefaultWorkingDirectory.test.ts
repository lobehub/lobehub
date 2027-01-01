import type { DeviceListItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  normalizeDefaultWorkingDirEntry,
  resolveAgentDefaultWorkingDirectoryState,
  toDefaultWorkingDirConfig,
} from './agentDefaultWorkingDirectory';

const makeDevice = (deviceId: string, overrides: Partial<DeviceListItem> = {}): DeviceListItem => ({
  channels: [],
  defaultCwd: null,
  deviceId,
  enroller: null,
  friendlyName: null,
  hostname: deviceId,
  identitySource: 'machine-id',
  lastSeen: '2026-12-21T00:00:00.000Z',
  online: true,
  platform: 'darwin',
  registered: true,
  scope: 'personal',
  visibility: 'private',
  workingDirs: [],
  ...overrides,
});

describe('resolveAgentDefaultWorkingDirectoryState', () => {
  it.each(['auto', 'sandbox', 'none', undefined] as const)(
    'stays hidden for non-device target %s',
    (panelTarget) => {
      const state = resolveAgentDefaultWorkingDirectoryState({
        canEditAgent: true,
        isDesktop: true,
        isPending: false,
        isTargetSelectable: true,
        isWorkspaceAgent: false,
        panelTarget,
      });

      expect(state.visible).toBe(false);
    },
  );

  it('hides local target on web', () => {
    const state = resolveAgentDefaultWorkingDirectoryState({
      canEditAgent: true,
      isDesktop: false,
      isPending: false,
      isTargetSelectable: true,
      isWorkspaceAgent: false,
      panelTarget: 'local',
    });

    expect(state.visible).toBe(false);
  });

  it('resolves a personal agent per-device choice on a bound device and allows clearing it', () => {
    const state = resolveAgentDefaultWorkingDirectoryState({
      agencyConfig: {
        workingDirByDevice: {
          'cloud-1': { path: '/srv/app', repoType: 'github' },
        },
      },
      canEditAgent: true,
      devices: [makeDevice('cloud-1', { defaultCwd: '/root' })],
      isConfirmedDevices: true,
      isDesktop: false,
      isPending: false,
      isTargetSelectable: true,
      isWorkspaceAgent: false,
      panelDeviceId: 'cloud-1',
      panelTarget: 'device',
    });

    expect(state).toEqual({
      deviceDefaultCwd: '/root',
      disabled: false,
      hasClearableSelection: true,
      isLocalDevice: false,
      selectedDir: '/srv/app',
      targetDeviceId: 'cloud-1',
      usesPersonalSlot: false,
      visible: true,
    });
  });

  it('falls back to device defaultCwd without offering clear when the agent has no override', () => {
    const state = resolveAgentDefaultWorkingDirectoryState({
      agencyConfig: {},
      canEditAgent: true,
      devices: [makeDevice('cloud-1', { defaultCwd: '/root' })],
      isConfirmedDevices: true,
      isDesktop: false,
      isPending: false,
      isTargetSelectable: true,
      isWorkspaceAgent: false,
      panelDeviceId: 'cloud-1',
      panelTarget: 'device',
    });

    expect(state.visible).toBe(true);
    expect(state.selectedDir).toBe('/root');
    expect(state.hasClearableSelection).toBe(false);
  });

  it('resolves the source repo path rather than an active worktree checkout', () => {
    const state = resolveAgentDefaultWorkingDirectoryState({
      agencyConfig: {
        workingDirByDevice: {
          'mac-1': {
            git: { activeWorktree: '/Users/me/.lobehub/worktrees/feat' },
            path: '/Users/me/repo',
          },
        },
      },
      canEditAgent: true,
      currentDeviceId: 'mac-1',
      devices: [makeDevice('mac-1')],
      isConfirmedDevices: true,
      isDesktop: true,
      isPending: false,
      isTargetSelectable: true,
      isWorkspaceAgent: false,
      panelTarget: 'local',
    });

    expect(state.visible).toBe(true);
    expect(state.isLocalDevice).toBe(true);
    expect(state.selectedDir).toBe('/Users/me/repo');
    expect(state.hasClearableSelection).toBe(true);
  });

  it('uses the personal local slot on desktop when a workspace agent targets this computer', () => {
    const state = resolveAgentDefaultWorkingDirectoryState({
      agencyConfig: {
        boundDeviceId: 'ws-cloud',
        workingDirByDevice: { 'ws-cloud': '/srv/team' },
      },
      canEditAgent: true,
      currentDeviceId: 'personal-mac',
      devices: [makeDevice('ws-cloud', { scope: 'workspace', visibility: 'public' })],
      executionScope: 'self',
      isConfirmedDevices: true,
      isDesktop: true,
      isPending: false,
      isTargetSelectable: true,
      isWorkspaceAgent: true,
      legacyAgentWorkingDirectory: '/Users/me/local-project',
      panelTarget: 'local',
    });

    expect(state).toMatchObject({
      disabled: false,
      hasClearableSelection: true,
      isLocalDevice: true,
      selectedDir: '/Users/me/local-project',
      targetDeviceId: 'personal-mac',
      usesPersonalSlot: true,
      visible: true,
    });
  });

  it('hides a workspace agent personal-device override when viewed from web', () => {
    const state = resolveAgentDefaultWorkingDirectoryState({
      agencyConfig: {},
      canEditAgent: true,
      devices: [makeDevice('ws-cloud', { scope: 'workspace', visibility: 'public' })],
      executionScope: 'self',
      isConfirmedDevices: true,
      isDesktop: false,
      isPending: false,
      isTargetSelectable: true,
      isWorkspaceAgent: true,
      panelDeviceId: 'personal-mac',
      panelTarget: 'device',
    });

    expect(state.visible).toBe(false);
  });

  it('uses shared workingDirByDevice for a workspace device on a workspace agent', () => {
    const state = resolveAgentDefaultWorkingDirectoryState({
      agencyConfig: {
        workingDirByDevice: { 'ws-cloud': '/srv/team-repo' },
      },
      canEditAgent: true,
      devices: [
        makeDevice('ws-cloud', {
          defaultCwd: '/srv',
          scope: 'workspace',
          visibility: 'public',
        }),
      ],
      executionScope: 'workspace',
      isConfirmedDevices: true,
      isDesktop: false,
      isPending: false,
      isTargetSelectable: true,
      isWorkspaceAgent: true,
      panelDeviceId: 'ws-cloud',
      panelTarget: 'device',
    });

    expect(state).toMatchObject({
      deviceDefaultCwd: '/srv',
      disabled: false,
      hasClearableSelection: true,
      selectedDir: '/srv/team-repo',
      targetDeviceId: 'ws-cloud',
      usesPersonalSlot: false,
      visible: true,
    });
  });

  it('disables editing when workspace scope is locked for non-managers or device list is unconfirmed', () => {
    const lockedByScope = resolveAgentDefaultWorkingDirectoryState({
      agencyConfig: {},
      canEditAgent: true,
      devices: [makeDevice('ws-cloud', { scope: 'workspace', visibility: 'public' })],
      executionScope: 'workspace',
      isConfirmedDevices: true,
      isDesktop: false,
      isPending: false,
      isTargetSelectable: false,
      isWorkspaceAgent: true,
      panelDeviceId: 'ws-cloud',
      panelTarget: 'device',
    });
    expect(lockedByScope.disabled).toBe(true);

    const unconfirmedWorkspaceDevice = resolveAgentDefaultWorkingDirectoryState({
      agencyConfig: {},
      canEditAgent: true,
      devices: [],
      isConfirmedDevices: false,
      isDesktop: false,
      isPending: false,
      isTargetSelectable: true,
      isWorkspaceAgent: true,
      panelDeviceId: 'ws-cloud',
      panelTarget: 'device',
    });
    expect(unconfirmedWorkspaceDevice.disabled).toBe(true);
  });
});

describe('normalizeDefaultWorkingDirEntry & toDefaultWorkingDirConfig', () => {
  it('trims paths, drops blank git fields, and preserves config metadata', () => {
    const normalized = normalizeDefaultWorkingDirEntry({
      environmentId: 'env-1',
      git: { activeWorktree: '   ', branch: ' main ' },
      path: '  /Users/me/repo  ',
      repoType: 'github',
    });

    expect(normalized).toEqual({
      environmentId: 'env-1',
      git: { branch: 'main' },
      path: '/Users/me/repo',
      repoType: 'github',
    });
    expect(toDefaultWorkingDirConfig(normalized!)).toEqual({
      environmentId: 'env-1',
      git: { branch: 'main' },
      path: '/Users/me/repo',
      repoType: 'github',
    });
    expect(normalizeDefaultWorkingDirEntry({ path: '   ' })).toBeUndefined();
  });
});
