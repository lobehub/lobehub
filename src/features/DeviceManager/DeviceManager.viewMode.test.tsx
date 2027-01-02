import type { DeviceListItem } from '@lobechat/types';
import { fireEvent, render, screen } from '@testing-library/react';
import type * as AhooksModule from 'ahooks';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as DeviceHealthSharedModule from './DeviceHealth/shared';
import DeviceManager from './DeviceManager';
import { DEVICE_VIEW_MODE_STORAGE_KEY } from './deviceViewMode';

const mocks = vi.hoisted(() => ({
  devices: [] as DeviceListItem[],
  enableBusinessFeatures: false,
  managedFeatured: false,
}));

vi.mock('ahooks', async (importOriginal) => {
  const actual = await importOriginal<typeof AhooksModule>();
  return { ...actual, useInViewport: () => [true] };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('@/store/device', () => ({
  useDeviceList: () => ({
    data: mocks.devices,
    error: undefined,
    isLoading: false,
    isValidating: false,
    mutate: vi.fn(),
  }),
}));

vi.mock('@/store/electron', () => ({
  useElectronStore: (selector: (s: any) => any) =>
    selector({
      gatewayDeviceInfo: undefined,
      useFetchGatewayDeviceInfo: () => {},
    }),
}));

vi.mock('@/store/serverConfig', () => ({
  serverConfigSelectors: { enableBusinessFeatures: () => mocks.enableBusinessFeatures },
  useServerConfigStore: (selector: () => boolean) => selector(),
}));

vi.mock('@/store/user', () => ({
  useUserStore: () => 'user_1',
}));

vi.mock('@/business/client/features/ManagedDeviceCreateEntry', () => ({
  default: ({ placement }: { placement: string }) => (
    <div data-testid={`managed-create-${placement}`} />
  ),
}));

vi.mock('@/business/client/features/ManagedDeviceMemberUsage', () => ({
  default: () => null,
}));

vi.mock('@/business/client/features/ManagedDeviceUsageSummary', () => ({
  default: () => null,
}));

vi.mock('@/business/client/hooks/useManagedDeviceFeatured', () => ({
  useManagedDeviceFeatured: () => mocks.managedFeatured,
}));

vi.mock('@/business/client/hooks/useManagedDeviceQuota', () => ({
  refreshManagedDeviceQuota: vi.fn(),
  useManagedDeviceQuota: () => undefined,
}));

vi.mock('@/business/client/hooks/useWorkspaceAdminCloudDevices', () => ({
  useWorkspaceAdminCloudDevices: () => ({
    extraDevices: [],
    governanceByDeviceId: new Map(),
    refresh: vi.fn(),
  }),
}));

vi.mock('./DeviceHealth/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof DeviceHealthSharedModule>();
  return { ...actual, useDeviceMetricSeries: () => ({ data: undefined }) };
});

vi.mock('./useCanEditDevice', () => ({
  useCanEditDevice: () => () => true,
}));

vi.mock('./useDeviceCardMutations', () => ({
  useDeviceCardMutations: () => ({
    removeDevice: { mutateAsync: vi.fn() },
    setVisibility: { mutateAsync: vi.fn() },
  }),
}));

vi.mock('./useDeviceActivityText', () => ({
  useDeviceActivityText: () => 'Online',
}));

vi.mock('./useOwnDeviceQuota', () => ({
  isOwnDeviceQuotaFull: () => false,
  useOwnDeviceQuota: () => ({ data: undefined }),
}));

vi.mock('@/features/DeviceStreaming/Pairing/PairingTag', () => ({
  default: () => null,
}));

vi.mock('@/features/DeviceStreaming/useRemoteView', () => ({
  useRemoteView: () => ({ open: vi.fn(), visible: false }),
}));

const sampleDevice: DeviceListItem = {
  architecture: 'arm64',
  channels: [{ channel: 'desktop', connectedAt: '2027-01-01T00:00:00Z' } as any],
  defaultCwd: null,
  deviceId: 'dev_1',
  enroller: null,
  friendlyName: 'Studio Mac',
  hostname: 'studio-mac.local',
  identitySource: 'desktop',
  lastSeen: '2027-01-01T00:00:00Z',
  online: true,
  platform: 'darwin',
  registered: true,
  scope: 'personal',
  visibility: 'private',
  workingDirs: [],
};

beforeEach(() => {
  window.localStorage.clear();
  mocks.devices = [sampleDevice];
  mocks.enableBusinessFeatures = false;
  mocks.managedFeatured = false;
});

describe('DeviceManager view mode toggle', () => {
  it('defaults to card view and switches cleanly to aligned list view', () => {
    mocks.enableBusinessFeatures = true;
    mocks.managedFeatured = true;

    render(<DeviceManager scope={'personal'} onConnect={vi.fn()} onOpenDevice={vi.fn()} />);

    expect(screen.getByText('Studio Mac')).toBeInTheDocument();
    expect(screen.queryByTestId('device-list-view')).not.toBeInTheDocument();
    expect(screen.getByTestId('managed-create-card')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('devices.view.list'));

    expect(screen.getByTestId('device-list-view')).toBeInTheDocument();
    expect(screen.getAllByTestId('device-list-row')).toHaveLength(1);
    expect(screen.getByTestId('managed-create-banner')).toBeInTheDocument();
    expect(window.localStorage.getItem(DEVICE_VIEW_MODE_STORAGE_KEY)).toBe('"list"');

    fireEvent.click(screen.getByLabelText('devices.view.card'));

    expect(screen.queryByTestId('device-list-view')).not.toBeInTheDocument();
    expect(window.localStorage.getItem(DEVICE_VIEW_MODE_STORAGE_KEY)).toBe('"card"');
  });

  it('hides the view toggle when the device list is empty', () => {
    mocks.devices = [];

    render(<DeviceManager scope={'personal'} onConnect={vi.fn()} onOpenDevice={vi.fn()} />);

    expect(screen.queryByLabelText('devices.view.list')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('devices.view.card')).not.toBeInTheDocument();
  });
});
