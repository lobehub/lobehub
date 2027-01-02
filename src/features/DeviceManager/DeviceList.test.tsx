import { type DeviceListItem, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { fireEvent, render, screen } from '@testing-library/react';
import type * as AhooksModule from 'ahooks';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as DeviceHealthSharedModule from './DeviceHealth/shared';
import DeviceList from './DeviceList';
import DeviceListRow from './DeviceListRow';

const mocks = vi.hoisted(() => ({
  canEdit: true,
  metricSeries: undefined as unknown,
  remoteViewVisible: false,
}));

vi.mock('ahooks', async (importOriginal) => {
  const actual = await importOriginal<typeof AhooksModule>();
  return { ...actual, useInViewport: () => [true] };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}(${JSON.stringify(opts)})` : key,
  }),
}));

vi.mock('./DeviceHealth/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof DeviceHealthSharedModule>();
  return { ...actual, useDeviceMetricSeries: () => ({ data: mocks.metricSeries }) };
});

vi.mock('./useCanEditDevice', () => ({
  useCanEditDevice: () => () => mocks.canEdit,
}));

vi.mock('./useDeviceCardMutations', () => ({
  useDeviceCardMutations: () => ({
    removeDevice: { mutateAsync: vi.fn() },
    setVisibility: { mutateAsync: vi.fn() },
  }),
}));

vi.mock('./useDeviceActivityText', () => ({
  useDeviceActivityText: () => 'Online · 2m ago',
}));

vi.mock('@/features/DeviceStreaming/useRemoteView', () => ({
  useRemoteView: () => ({ open: vi.fn(), visible: mocks.remoteViewVisible }),
}));

vi.mock('@/store/user', () => ({
  useUserStore: () => 'user_1',
}));

const makeDevice = (overrides: Partial<DeviceListItem> = {}): DeviceListItem => ({
  architecture: 'arm64',
  channels: [{ channel: 'desktop', connectedAt: '2027-01-01T00:00:00Z' } as any],
  defaultCwd: null,
  deviceId: 'dev_1',
  enroller: null,
  friendlyName: 'MacBook Pro',
  hostname: 'mbp-14.local',
  identitySource: 'desktop',
  lastSeen: '2027-01-01T00:00:00Z',
  online: true,
  platform: 'darwin',
  registered: true,
  scope: 'personal',
  visibility: 'private',
  workingDirs: [],
  ...overrides,
});

beforeEach(() => {
  mocks.canEdit = true;
  mocks.metricSeries = undefined;
  mocks.remoteViewVisible = false;
});

describe('DeviceList & DeviceListRow', () => {
  it('renders column headers and aligned device rows with identity, metadata and status', () => {
    const onOpen = vi.fn();
    render(
      <DeviceList>
        <DeviceListRow isCurrent device={makeDevice()} onOpen={onOpen} />
      </DeviceList>,
    );

    expect(screen.getByText('devices.list.columns.device')).toBeInTheDocument();
    expect(screen.getByText('devices.list.columns.status')).toBeInTheDocument();
    expect(screen.getByText('devices.list.columns.load')).toBeInTheDocument();

    expect(screen.getByText('MacBook Pro')).toBeInTheDocument();
    expect(screen.getByText('devices.currentBadge')).toBeInTheDocument();
    expect(screen.getByText(/mbp-14\.local/)).toBeInTheDocument();
    expect(screen.getByText('Online · 2m ago')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('device-list-row'));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('supports keyboard Enter navigation and keeps governance-only rows read-only', () => {
    const onOpen = vi.fn();
    const { rerender } = render(
      <DeviceList>
        <DeviceListRow device={makeDevice()} onOpen={onOpen} />
      </DeviceList>,
    );

    const row = screen.getByTestId('device-list-row');
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledTimes(1);

    rerender(
      <DeviceList showEnroller>
        <DeviceListRow
          showEnroller
          adminGovernance={{
            canSuspend: false,
            cycleUsageLabel: '12.5h',
            governanceOnly: true,
            memberPrivateBadge: 'Member private',
            onReclaim: vi.fn(),
            onSuspend: vi.fn(),
            phase: 'suspended',
            reclaimLabel: 'Reclaim',
            suspendLabel: 'Suspend',
          }}
          device={makeDevice({
            identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
            scope: 'workspace',
          })}
        />
      </DeviceList>,
    );

    const govRow = screen.getByTestId('device-list-row');
    expect(govRow).toHaveAttribute('data-governance-only', 'true');
    expect(govRow).not.toHaveAttribute('role', 'link');
    expect(screen.getByText('12.5h')).toBeInTheDocument();
    expect(screen.getByText('devices.managed.status.sleeping')).toBeInTheDocument();
  });
});
