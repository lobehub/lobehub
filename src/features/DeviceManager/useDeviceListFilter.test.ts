import type { DeviceListItem } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useDeviceListFilter } from './useDeviceListFilter';

const device = (
  deviceId: string,
  friendlyName: string,
  hostname: string,
  visibility: DeviceListItem['visibility'],
) =>
  ({
    deviceId,
    enroller: null,
    friendlyName,
    hostname,
    platform: 'linux',
    scope: 'workspace',
    visibility,
  }) as DeviceListItem;

const devices = [
  device('a', 'Build Server', 'ci-runner-01', 'public'),
  device('b', 'Design Mac', 'design-mbp', 'private'),
  device('c', 'GPU Box', 'ci-runner-02', 'private'),
];

const names = (list: DeviceListItem[]) => list.map((d) => d.friendlyName);

describe('useDeviceListFilter', () => {
  it('keeps device sections based on the inventory when a search hides the cloud host', () => {
    const cloud = { ...devices[0], identitySource: 'managed-cloud-device' };
    const { result } = renderHook(() =>
      useDeviceListFilter([devices[1], cloud], { visibility: true }),
    );

    expect(result.current.managedCount).toBe(1);
    expect(names(result.current.managedDevices)).toEqual(['Build Server']);
    expect(names(result.current.ownDevices)).toEqual(['Design Mac']);

    act(() => result.current.setKeyword('design'));
    expect(result.current.managedCount).toBe(1);
    expect(result.current.managedDevices).toEqual([]);
    expect(names(result.current.ownDevices)).toEqual(['Design Mac']);
  });

  it('filters by name and by hostname, and restores every device once cleared', () => {
    const { result } = renderHook(() => useDeviceListFilter(devices, { visibility: true }));
    expect(names(result.current.visibleDevices)).toEqual(['Build Server', 'Design Mac', 'GPU Box']);

    act(() => result.current.setKeyword('design'));
    expect(names(result.current.visibleDevices)).toEqual(['Design Mac']);

    act(() => result.current.setKeyword('CI-RUNNER'));
    expect(names(result.current.visibleDevices)).toEqual(['Build Server', 'GPU Box']);

    act(() => result.current.setKeyword(''));
    expect(result.current.visibleDevices).toHaveLength(3);
  });

  it('stacks the search on the visibility filter', () => {
    const { result } = renderHook(() => useDeviceListFilter(devices, { visibility: true }));

    act(() => result.current.setVisibilityFilter('private'));
    expect(names(result.current.visibleDevices)).toEqual(['Design Mac', 'GPU Box']);

    act(() => result.current.setKeyword('runner'));
    expect(names(result.current.visibleDevices)).toEqual(['GPU Box']);

    act(() => result.current.setVisibilityFilter('workspace'));
    expect(names(result.current.visibleDevices)).toEqual(['Build Server']);
  });

  it('ignores the visibility filter where it does not apply', () => {
    const { result } = renderHook(() => useDeviceListFilter(devices, { visibility: false }));

    act(() => result.current.setVisibilityFilter('private'));
    expect(result.current.visibleDevices).toHaveLength(3);
  });

  it('reports a search miss as the search empty state, not the filter one', () => {
    const { result } = renderHook(() => useDeviceListFilter(devices, { visibility: true }));

    act(() => result.current.setKeyword('nope'));
    expect(result.current.visibleDevices).toEqual([]);
    expect(result.current.emptyKind).toBe('search');

    act(() => {
      result.current.setKeyword('   ');
      result.current.setVisibilityFilter('private');
    });
    expect(result.current.emptyKind).toBe('visibility');
  });
});
