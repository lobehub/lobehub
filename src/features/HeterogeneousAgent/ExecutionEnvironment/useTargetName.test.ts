import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTargetName } from './useTargetName';

const mocks = vi.hoisted(() => ({
  list: { data: [] as unknown[], isConfirmed: true },
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/store/device', () => ({ useDeviceList: () => mocks.list }));

const nameOf = (target: Parameters<ReturnType<typeof useTargetName>>[0]) =>
  renderHook(() => useTargetName()).result.current(target);

describe('useTargetName', () => {
  beforeEach(() => {
    mocks.list = { data: [], isConfirmed: true };
  });

  it('names a machine created before the device list has it', () => {
    expect(nameOf({ deviceId: '314e890e', deviceName: 'Live2D', target: 'device' })).toBe('Live2D');
  });

  it('prefers the current name in the device list', () => {
    mocks.list.data = [{ deviceId: '314e890e', friendlyName: 'Renamed' }];
    expect(nameOf({ deviceId: '314e890e', deviceName: 'Live2D', target: 'device' })).toBe(
      'Renamed',
    );
  });

  it('never shows the raw id of a device it cannot find', () => {
    expect(nameOf({ deviceId: '314e890e', target: 'device' })).toBe(
      'chat:heteroAgent.executionTarget.unknownDevice',
    );
    mocks.list.isConfirmed = false;
    expect(nameOf({ deviceId: '314e890e', target: 'device' })).toBe(
      'chat:heteroAgent.executionTarget.loading',
    );
  });
});
