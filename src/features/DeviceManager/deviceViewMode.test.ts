import { type DeviceListItem, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { buildDeviceListMetaParts, normalizeDeviceViewMode } from './deviceViewMode';

describe('normalizeDeviceViewMode', () => {
  it('defaults to card for unknown or missing values', () => {
    expect(normalizeDeviceViewMode(undefined)).toBe('card');
    expect(normalizeDeviceViewMode(null)).toBe('card');
    expect(normalizeDeviceViewMode('grid')).toBe('card');
    expect(normalizeDeviceViewMode('card')).toBe('card');
  });

  it('keeps list when explicitly selected', () => {
    expect(normalizeDeviceViewMode('list')).toBe('list');
  });
});

describe('buildDeviceListMetaParts', () => {
  const baseDevice: Pick<
    DeviceListItem,
    | 'channels'
    | 'deviceId'
    | 'hostname'
    | 'identitySource'
    | 'scope'
    | 'sharedFromPersonal'
    | 'sharedWorkspaces'
  > = {
    channels: [{ channel: 'desktop', connectedAt: '2027-01-01T00:00:00Z' } as any],
    deviceId: 'dev_1',
    hostname: 'macbook-pro.local',
    identitySource: 'desktop',
    scope: 'personal',
    sharedFromPersonal: false,
    sharedWorkspaces: [],
  };

  it('joins platform, client kinds, distinct hostname, id fragment and share count into one clean line', () => {
    const parts = buildDeviceListMetaParts({
      device: {
        ...baseDevice,
        sharedWorkspaces: [{ workspaceId: 'ws_1', workspaceName: 'Team' }] as any,
      },
      hasDistinctHostname: true,
      idFragment: 'a1b2',
      isGovernanceOnly: false,
      platformLabel: 'macOS · Apple Silicon',
      sharedWorkspacesLabel: 'Shared in 1 workspace',
    });

    expect(parts).toEqual([
      'macOS · Apple Silicon',
      'Desktop',
      'macbook-pro.local',
      '#a1b2',
      'Shared in 1 workspace',
    ]);
  });

  it('omits hostname when not distinct or for managed cloud devices', () => {
    const parts = buildDeviceListMetaParts({
      device: {
        ...baseDevice,
        hostname: 'cloud-host-1',
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      },
      hasDistinctHostname: true,
      isGovernanceOnly: false,
      managedSpecLabel: '4 vCPU · 8 GiB',
      platformLabel: 'Linux',
    });

    expect(parts).toEqual(['Linux', 'Desktop', '4 vCPU · 8 GiB']);
  });

  it('only keeps managed spec for governance-only private cloud rows', () => {
    const parts = buildDeviceListMetaParts({
      device: {
        ...baseDevice,
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        scope: 'workspace',
      },
      hasDistinctHostname: true,
      isGovernanceOnly: true,
      managedSpecLabel: '2 vCPU · 4 GiB',
      platformLabel: 'Linux',
    });

    expect(parts).toEqual(['2 vCPU · 4 GiB']);
  });

  it('includes sharedByLabel for workspace devices shared from personal', () => {
    const parts = buildDeviceListMetaParts({
      device: {
        ...baseDevice,
        scope: 'workspace',
        sharedFromPersonal: true,
      },
      hasDistinctHostname: false,
      isGovernanceOnly: false,
      platformLabel: 'macOS',
      sharedByLabel: 'Shared by Arvin',
    });

    expect(parts).toEqual(['macOS', 'Desktop', 'Shared by Arvin']);
  });
});
