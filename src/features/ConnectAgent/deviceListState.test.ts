import type { DeviceListItem } from '@lobechat/types';
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  getDeviceListState,
  getScanDeviceOption,
  isListableDevice,
  resolveConnectTargetPlan,
} from './deviceListState';

describe('getScanDeviceOption', () => {
  it('offers wake on selection only for a confirmed, wakeable offline machine', () => {
    const sleeping = {
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      managedPhase: 'suspended',
      online: false,
    } as DeviceListItem;
    expect(getScanDeviceOption(sleeping)).toEqual({
      disabled: false,
      label: 'heteroAgent.executionTarget.wakesWhenUsed',
    });
    expect(getScanDeviceOption({ ...sleeping, onlineUnknown: true }).disabled).toBe(true);
    expect(getScanDeviceOption({ ...sleeping, managedPhase: 'failed' }).disabled).toBe(true);
    expect(getScanDeviceOption({ ...sleeping, identitySource: null }).disabled).toBe(true);
  });
});

describe('getDeviceListState', () => {
  it('keeps an empty device result in loading state while the request is in flight', () => {
    expect(getDeviceListState({ hasDevices: false, isConfirmed: true, isFetching: true })).toBe(
      'loading',
    );
  });

  it('reports empty only after the server confirmed the list', () => {
    expect(getDeviceListState({ hasDevices: false, isConfirmed: true, isFetching: false })).toBe(
      'empty',
    );
  });

  it('keeps an unconfirmed stored copy without rows loading while no request has failed', () => {
    expect(getDeviceListState({ hasDevices: false, isConfirmed: false, isFetching: false })).toBe(
      'loading',
    );
  });

  it('keeps cached devices visible during revalidation', () => {
    expect(getDeviceListState({ hasDevices: true, isConfirmed: false, isFetching: true })).toBe(
      'ready',
    );
  });
});

describe('getDeviceListState when the request fails', () => {
  it('reports an error, not an endless skeleton, for an unconfirmed pool without rows', () => {
    expect(
      getDeviceListState({
        error: new Error('network down'),
        hasDevices: false,
        isConfirmed: false,
        isFetching: false,
      }),
    ).toBe('error');
  });

  it('shows a retry in flight as loading', () => {
    expect(
      getDeviceListState({
        error: new Error('network down'),
        hasDevices: false,
        isConfirmed: false,
        isFetching: true,
      }),
    ).toBe('loading');
  });
});

describe('isListableDevice', () => {
  const personal = { deviceId: 'dev_p', scope: 'personal' } as DeviceListItem;
  const shared = { deviceId: 'dev_w', scope: 'workspace' } as DeviceListItem;

  it('keeps personal devices out of a workspace', () => {
    expect(isListableDevice(personal, true)).toBe(false);
    expect(isListableDevice(shared, true)).toBe(true);
  });

  it('lists every device outside a workspace', () => {
    expect(isListableDevice(personal, false)).toBe(true);
  });

  it('only offers self-connected machines for third-party runtimes, within the allowed scope', () => {
    const cloud = { ...personal, identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE };
    expect(isListableDevice(cloud, false, true)).toBe(false);
    expect(isListableDevice(personal, false, true)).toBe(true);
    expect(isListableDevice(personal, true, true)).toBe(false);
    expect(isListableDevice(shared, true, true)).toBe(true);
    expect(isListableDevice(cloud, false)).toBe(true);
  });
});

describe('resolveConnectTargetPlan', () => {
  it('binds this computer directly on personal agents', () => {
    expect(
      resolveConnectTargetPlan({
        activeWorkspaceId: null,
        localDeviceId: 'desktop-win-1',
        target: { kind: 'local' },
      }),
    ).toEqual({
      createTarget: { deviceId: 'desktop-win-1', kind: 'local' },
    });
  });

  it('routes a workspace agent on a personal local machine to a per-user override instead of shared boundDeviceId', () => {
    expect(
      resolveConnectTargetPlan({
        activeWorkspaceId: 'ws-1',
        localDeviceId: 'desktop-win-1',
        localRow: { deviceId: 'desktop-win-1', scope: 'personal', visibility: 'private' },
        target: { kind: 'local' },
      }),
    ).toEqual({
      createTarget: { kind: 'local' },
      workspaceOverrideDeviceId: 'desktop-win-1',
    });
  });

  it('binds a public workspace machine directly on the shared workspace agent', () => {
    expect(
      resolveConnectTargetPlan({
        activeWorkspaceId: 'ws-1',
        localDeviceId: 'ws-box-1',
        localRow: { deviceId: 'ws-box-1', scope: 'workspace', visibility: 'public' },
        target: { kind: 'local' },
      }),
    ).toEqual({
      createTarget: { deviceId: 'ws-box-1', kind: 'device' },
    });
  });
});
