import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { deviceService } from '@/services/device';
import { localFileService } from '@/services/electron/localFileService';

import { DirectoryBrowser } from '../DirectoryBrowser';
import { useDeviceDirectorySource } from './useDeviceDirectorySource';
import { resetInflightWakes } from './useManagedDeviceWake';

interface Row {
  deviceId: string;
  identitySource?: string;
  online: boolean;
  scope: 'personal' | 'workspace';
}

const sleepingCloud: Row = {
  deviceId: 'cloud-1',
  identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  online: false,
  scope: 'personal',
};

/** The device list as the server reports it; `refresh` is what the next poll returns. */
const deviceList = create<{ devices: Row[]; refresh: () => Row[] }>(() => ({
  devices: [],
  refresh: () => [],
}));

/** Stable like the real store action, so it does not restart the wake effect. */
const refreshDevices = async () => {
  const next = deviceList.getState().refresh();
  deviceList.setState({ devices: next });
  return next;
};

vi.mock('@/store/device/useDeviceList', () => ({
  useDeviceList: () => ({
    data: deviceList((s) => s.devices),
    error: undefined,
    isConfirmed: true,
    isLoading: false,
    isValidating: false,
    mutate: refreshDevices,
  }),
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => undefined,
}));

vi.mock('@/services/device', () => ({
  deviceService: { browseDirectory: vi.fn(), createDirectory: vi.fn(), wakeManagedDevice: vi.fn() },
}));

/** Every id this desktop is registered under; empty on the web. */
const localMachine = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock('@/hooks/useLocalMachineDeviceIds', () => ({
  useLocalMachineDeviceIds: () => localMachine.ids,
}));

const wrapper = ({ children }: { children: ReactNode }) => (
  <SWRConfig value={{ dedupingInterval: 0, provider: () => new Map() }}>{children}</SWRConfig>
);

const renderListing = (deviceId: string) =>
  renderHook(() => useDeviceDirectorySource(deviceId).useListing(), { wrapper });

describe('useDeviceDirectorySource', () => {
  beforeEach(() => {
    resetInflightWakes();
    vi.mocked(deviceService.browseDirectory)
      .mockReset()
      .mockResolvedValue({
        entries: [{ name: 'src', path: '/home/agent/src', readable: true }],
        path: '/home/agent',
      } as any);
    vi.mocked(deviceService.wakeManagedDevice)
      .mockReset()
      .mockResolvedValue({} as any);
  });

  it('wakes a sleeping cloud device before it lists, and lists once it is online', async () => {
    deviceList.setState({
      devices: [sleepingCloud],
      refresh: () => [{ ...sleepingCloud, online: true }],
    });

    const { result } = renderListing('cloud-1');

    await waitFor(() => expect(result.current.entries).toHaveLength(1));
    expect(deviceService.wakeManagedDevice).toHaveBeenCalledWith({
      deviceId: 'cloud-1',
      scope: 'personal',
    });
    // Listed only after the wake: a listing sent to the sleeping device answers "unavailable".
    expect(vi.mocked(deviceService.wakeManagedDevice).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(deviceService.browseDirectory).mock.invocationCallOrder[0],
    );
  });

  it('says it is waking the device while the device starts', async () => {
    // Never answers, so the device stays asleep for the whole test.
    vi.mocked(deviceService.wakeManagedDevice).mockReturnValue(
      new Promise(() => {}) as unknown as ReturnType<typeof deviceService.wakeManagedDevice>,
    );
    deviceList.setState({ devices: [sleepingCloud], refresh: () => [sleepingCloud] });

    const { result } = renderListing('cloud-1');

    await waitFor(() => expect(deviceService.wakeManagedDevice).toHaveBeenCalled());
    expect(result.current.isLoading).toBe(true);
    expect(result.current.loadingLabel).toBe('workingDirectory.deviceWaking');
    expect(deviceService.browseDirectory).not.toHaveBeenCalled();
  });

  it('reports a failed wake, and wakes again on retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(deviceService.wakeManagedDevice).mockRejectedValueOnce(new Error('refused'));
    deviceList.setState({
      devices: [sleepingCloud],
      refresh: () => [{ ...sleepingCloud, online: true }],
    });

    const { result } = renderListing('cloud-1');

    await waitFor(() =>
      expect(result.current.errorLabel).toBe('workingDirectory.deviceWakeFailed'),
    );
    expect(deviceService.browseDirectory).not.toHaveBeenCalled();

    act(() => result.current.retry());

    await waitFor(() => expect(result.current.entries).toHaveLength(1));
    expect(deviceService.wakeManagedDevice).toHaveBeenCalledTimes(2);
  });

  it('lists an ordinary device without waking it', async () => {
    deviceList.setState({
      devices: [
        { deviceId: 'mac-1', identitySource: 'machine-id', online: true, scope: 'personal' },
      ],
    });

    const { result } = renderListing('mac-1');

    await waitFor(() => expect(result.current.entries).toHaveLength(1));
    expect(deviceService.wakeManagedDevice).not.toHaveBeenCalled();
  });

  describe('open in the file manager', () => {
    const openButton = () => screen.queryByRole('button', { name: /workingDirectory\.openIn/ });

    const Browser = () => (
      <DirectoryBrowser
        loading={false}
        source={useDeviceDirectorySource('mac-1')}
        onCancel={vi.fn()}
        onSelect={vi.fn()}
      />
    );

    const renderBrowser = async (localIds: string[]) => {
      localMachine.ids = localIds;
      deviceList.setState({
        devices: [
          { deviceId: 'mac-1', identitySource: 'machine-id', online: true, scope: 'personal' },
        ],
      });
      render(<Browser />, { wrapper });
      await screen.findByText('src');
    };

    afterEach(() => {
      localMachine.ids = [];
    });

    it('opens the folder of this machine without browsing into it', async () => {
      const openLocalFolder = vi
        .spyOn(localFileService, 'openLocalFolder')
        .mockResolvedValue({ success: true });
      await renderBrowser(['mac-1']);
      vi.mocked(deviceService.browseDirectory).mockClear();

      fireEvent.keyDown(openButton()!, { key: 'Enter' });
      fireEvent.click(openButton()!);

      expect(openLocalFolder).toHaveBeenCalledExactlyOnceWith({
        isDirectory: true,
        path: '/home/agent/src',
      });
      expect(deviceService.browseDirectory).not.toHaveBeenCalled();
    });

    it('offers nothing for the folders of another machine', async () => {
      await renderBrowser(['mac-2']);

      expect(openButton()).not.toBeInTheDocument();
    });

    it('knows this machine by the id it has in a workspace', async () => {
      await renderBrowser(['my-personal-id', 'mac-1']);

      expect(openButton()).toBeInTheDocument();
    });

    it('offers nothing on the web', async () => {
      await renderBrowser([]);

      expect(openButton()).not.toBeInTheDocument();
    });
  });
});
