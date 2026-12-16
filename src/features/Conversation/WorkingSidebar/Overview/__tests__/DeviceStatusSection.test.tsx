import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import DeviceStatusSection from '../DeviceStatusSection';

const navigate = vi.fn();

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => navigate,
}));

vi.mock('../useBoundDevice', () => ({
  useBoundDevice: (deviceId: string) => ({
    device: { channels: [], deviceId, friendlyName: 'Dev box', hostname: 'dev-box' },
    status: 'ready',
  }),
}));

vi.mock('@/features/DeviceManager/DeviceHealth/shared', () => ({
  useDeviceMetricSeries: () => ({ data: undefined, error: undefined }),
}));

vi.mock('@/features/DeviceManager/DeviceActivity/RunningUsers', () => ({
  DeviceRunningSummaryValue: () => null,
}));

vi.mock('@/features/DeviceManager/useDeviceActivityText', () => ({
  useDeviceActivityText: () => 'Offline',
}));

describe('DeviceStatusSection', () => {
  beforeEach(() => navigate.mockReset());

  it('opens the device detail page from the header action', () => {
    render(<DeviceStatusSection active deviceId={'dev/1'} />);

    fireEvent.click(screen.getByTestId('overview-device-detail'));

    expect(navigate).toHaveBeenCalledWith('/settings/devices/dev%2F1');
  });
});
