import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { fireEvent, render as renderWithoutStore, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ServerConfigStoreProvider } from '@/store/serverConfig/Provider';

import DeviceStatusSection from '../DeviceStatusSection';

const navigate = vi.fn();
let device: Record<string, unknown>;

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => navigate,
}));

vi.mock('../useBoundDevice', () => ({
  useBoundDevice: (deviceId: string) => ({ device: { deviceId, ...device }, status: 'ready' }),
}));

vi.mock('@/features/DeviceManager/DeviceHealth/shared', () => ({
  useDeviceMetricSeries: () => ({ data: undefined, error: undefined }),
}));

vi.mock('@/features/DeviceManager/DeviceActivity/RunningUsers', () => ({
  DeviceRunningSummaryValue: () => null,
}));

vi.mock('@/features/DeviceManager/useDeviceActivityText', () => ({
  useDeviceActivityText: () => 'activity-text',
}));

const render = (ui: ReactElement) => renderWithoutStore(ui, { wrapper: ServerConfigStoreProvider });

const connected = { channels: [{ connectedAt: new Date().toISOString() }] };

describe('DeviceStatusSection', () => {
  beforeEach(() => {
    navigate.mockReset();
    device = { channels: [], friendlyName: 'Dev box', hostname: 'dev-box', platform: 'linux' };
  });

  it('opens the device detail page from the header action', () => {
    render(<DeviceStatusSection active deviceId={'dev/1'} />);

    fireEvent.click(screen.getByTestId('overview-device-detail'));

    expect(navigate).toHaveBeenCalledWith('/settings/devices/dev%2F1');
  });

  it('says nothing beside the name once the device is connected and settled', () => {
    device = { ...device, ...connected, architecture: 'x86_64' };
    render(<DeviceStatusSection active deviceId={'dev'} />);

    expect(screen.queryByTestId('overview-device-sub')).toBeNull();
    expect(screen.getByTestId('overview-device-tile').getAttribute('title')).toBe('Linux · x86_64');
  });

  it('keeps the presence line while the device is offline', () => {
    render(<DeviceStatusSection active deviceId={'dev'} />);

    expect(screen.getByTestId('overview-device-sub').textContent).toBe('activity-text');
  });

  it('shows a starting cloud device as starting, with its OS in the tile and a cloud badge', () => {
    device = {
      ...device,
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      managedPhase: 'waking',
    };
    render(<DeviceStatusSection active deviceId={'dev'} />);

    expect(screen.getByTestId('overview-device-sub').textContent).toBe('activity-text');
    expect(screen.getByTestId('overview-device-cloud')).toBeTruthy();
    expect(screen.getByTestId('overview-device-tile').querySelector('svg')).toBeTruthy();
  });

  it('labels a settled cloud device as cloud plus its OS on the tile', () => {
    device = { ...device, ...connected, identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE };
    render(<DeviceStatusSection active deviceId={'dev'} />);

    expect(screen.getByTestId('overview-device-tile').getAttribute('title')).toBe(
      'devices.managed.badge · Linux',
    );
  });

  it('offers the hostname for copying, and a dash without one', () => {
    const { unmount } = render(<DeviceStatusSection active deviceId={'dev'} />);
    expect(screen.getByTestId('overview-device-hostname').textContent).toBe('dev-box');
    expect(screen.getByTestId('overview-device-hostname-copy')).toBeTruthy();
    unmount();

    device = { ...device, hostname: null };
    render(<DeviceStatusSection active deviceId={'dev'} />);
    expect(screen.getByTestId('overview-device-hostname').textContent).toBe('—');
    expect(screen.queryByTestId('overview-device-hostname-copy')).toBeNull();
  });
});
