import type { DeviceListItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { pickableExternalAgentDevices } from './pickableDevices';

const device = (id: string, over: Partial<DeviceListItem>) =>
  ({ deviceId: id, online: true, ...over }) as DeviceListItem;

const devices = [
  device('personal', { scope: 'personal' }),
  device('ws-public', { scope: 'workspace', visibility: 'public' }),
  device('ws-private', { scope: 'workspace', visibility: 'private' }),
  device('ws-public-offline', { online: false, scope: 'workspace', visibility: 'public' }),
];
const ids = (list: DeviceListItem[]) => list.map((d) => d.deviceId);

describe('pickableExternalAgentDevices', () => {
  it('lets a personal agent use any online device', () => {
    expect(ids(pickableExternalAgentDevices(devices, { isWorkspaceAgent: false }))).toEqual([
      'personal',
      'ws-public',
      'ws-private',
    ]);
  });

  it('limits a public workspace agent to shared workspace devices', () => {
    expect(
      ids(pickableExternalAgentDevices(devices, { isPrivateAgent: false, isWorkspaceAgent: true })),
    ).toEqual(['ws-public']);
  });

  it('adds the caller private workspace devices for a private workspace agent', () => {
    expect(
      ids(pickableExternalAgentDevices(devices, { isPrivateAgent: true, isWorkspaceAgent: true })),
    ).toEqual(['ws-public', 'ws-private']);
  });

  it('handles an unloaded device list', () => {
    expect(pickableExternalAgentDevices(undefined, { isWorkspaceAgent: true })).toEqual([]);
  });
});
