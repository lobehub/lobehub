import {
  DEVICE_TERMINAL_METADATA_KEY,
  type DeviceListItem,
  MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
} from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import type { ManagedDeviceWake } from '@/features/WorkingDirectory/sources/useManagedDeviceWake';

import { useChatTerminalStore } from './store';
import { LOCAL_TARGET } from './targetOptions';
import { useTerminalTarget } from './useTerminalTarget';

const device = (deviceId: string, defaultCwd: string) =>
  ({ defaultCwd, deviceId, online: true }) as DeviceListItem;

const cloudDevice = (overrides: Partial<DeviceListItem> = {}) =>
  ({
    channels: [],
    defaultCwd: '/cloud/home',
    deviceId: 'dev_cloud',
    friendlyName: 'Dev',
    identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
    managedPhase: 'suspended',
    online: false,
    scope: 'workspace',
    ...overrides,
  }) as unknown as DeviceListItem;

const { deviceStore, env, wakeHook, wakeRetry } = vi.hoisted(() => ({
  deviceStore: { current: undefined as any },
  env: {
    currentDeviceId: undefined as string | undefined,
    gatewayMode: true,
    go: false,
    isDesktop: false,
  },
  wakeHook: vi.fn(),
  wakeRetry: vi.fn(),
}));

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get isDesktop() {
    return env.isDesktop;
  },
}));

// The topic runs on dev_b, in a directory that only exists there.
vi.mock('@/hooks/useEffectiveAgencyConfig', () => ({
  useEffectiveAgencyConfig: () => ({
    agencyConfig: { boundDeviceId: 'dev_b', executionTarget: 'device' },
    isPreferenceLoading: false,
    workspaceScoped: false,
  }),
}));
vi.mock('@/hooks/useEffectiveWorkingDirectory', () => ({
  useEffectiveWorkingDirectory: () => '/repo-on-b',
}));
vi.mock('@/helpers/gatewayMode', () => ({ useIsGatewayModeEnabled: () => env.gatewayMode }));
vi.mock('@/hooks/useTurnBinding', () => ({ useTurnBinding: () => env.go }));

vi.mock('@/store/electron', () => ({
  useElectronStore: (selector: (s: unknown) => unknown) =>
    selector({ gatewayDeviceInfo: { deviceId: env.currentDeviceId } }),
}));
vi.mock('@/features/DeviceManager/devicePicker', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCurrentMachine: () => ({ ids: env.currentDeviceId ? [env.currentDeviceId] : [] }),
}));
vi.mock('@/store/device', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDeviceStore: Object.assign(
    (selector: (s: unknown) => unknown) => deviceStore.current(selector),
    { getState: () => deviceStore.current.getState() },
  ),
}));
vi.mock('@/features/WorkingDirectory/sources/useManagedDeviceWake', () => ({
  useManagedDeviceWake: (deviceId: string): ManagedDeviceWake => wakeHook(deviceId),
}));

const createTab = vi.fn(async () => undefined);

beforeEach(() => {
  env.currentDeviceId = undefined;
  env.gatewayMode = true;
  env.go = false;
  env.isDesktop = false;
  wakeRetry.mockClear();
  wakeHook.mockReset();
  wakeHook.mockImplementation((deviceId: string) => ({
    deviceName: deviceId ? 'Dev' : undefined,
    retry: wakeRetry,
    sleeping: false,
    status: deviceId ? 'waking' : 'ready',
  }));
  deviceStore.current = create(() => ({
    deviceListMap: { all: [device('dev_a', '/home/a'), device('dev_b', '/home/b')] },
    deviceListReplica: { entries: { all: { source: 'server' } } },
    useFetchDevices: () => ({ error: undefined }),
  }));
  useChatTerminalStore.setState({ createTab, devicePickByTopic: {}, tabsByTopic: {} });
  createTab.mockClear();
});

describe('useTerminalTarget', () => {
  it('follows the device of a Go topic while Gateway Mode is off', () => {
    env.gatewayMode = false;
    env.isDesktop = true;
    env.go = true;
    const { result } = renderHook(() => useTerminalTarget('tpc_1', 'agt_1'));
    expect(result.current.targetDeviceId).toBe('dev_b');
  });

  it("defaults to the topic's device, in the conversation's directory", () => {
    const { result } = renderHook(() => useTerminalTarget('tpc_1', 'agt_1'));

    expect(result.current).toMatchObject({
      canSpawn: true,
      cwd: '/repo-on-b',
      targetDeviceId: 'dev_b',
    });
  });

  it("opens the switched-to device's shell in that device's directory, not the old target's", () => {
    const { result } = renderHook(() => useTerminalTarget('tpc_1', 'agt_1'));

    act(() => result.current.selectTarget('dev_a'));

    expect(createTab).toHaveBeenCalledWith('tpc_1', '/home/a', 'dev_a');
    expect(result.current).toMatchObject({ cwd: '/home/a', targetDeviceId: 'dev_a' });
  });

  it("goes back to the conversation's directory when switching back to its device", () => {
    useChatTerminalStore.setState({ devicePickByTopic: { tpc_1: { deviceId: 'dev_a' } } });
    const { result } = renderHook(() => useTerminalTarget('tpc_1', 'agt_1'));

    act(() => result.current.selectTarget('dev_b'));

    expect(createTab).toHaveBeenCalledWith('tpc_1', '/repo-on-b', 'dev_b');
  });

  it('does not carry the remote directory over when switching to this computer', () => {
    env.isDesktop = true;
    env.currentDeviceId = 'dev_local';
    const { result } = renderHook(() => useTerminalTarget('tpc_1', 'agt_1'));

    act(() => result.current.selectTarget(LOCAL_TARGET));

    expect(createTab).toHaveBeenCalledWith('tpc_1', undefined, undefined);
  });

  it("offers a desktop app's remote device but not this desktop's own row", () => {
    env.isDesktop = true;
    env.currentDeviceId = 'dev_local';
    const desktopChannel = { channel: 'desktop', connectedAt: '', hostname: null, platform: null };
    const metadata = { [DEVICE_TERMINAL_METADATA_KEY]: '1' };
    deviceStore.current.setState({
      deviceListMap: {
        all: [
          { ...device('dev_local', '/home/local'), channels: [desktopChannel], metadata },
          { ...device('dev_b', '/home/b'), channels: [desktopChannel], metadata },
          { ...device('dev_old', '/home/old'), channels: [desktopChannel] },
        ],
      },
    });

    const { result } = renderHook(() => useTerminalTarget('tpc_1', 'agt_1'));

    expect(result.current.targets.map((target) => target.deviceId)).toEqual(['dev_b']);
    expect(result.current.targetDeviceId).toBe('dev_b');
  });

  it('keeps a sleeping managed cloud device selectable, wakes it, and waits until online to spawn', () => {
    const sleepingCloud = cloudDevice({ defaultCwd: '/workspace', deviceId: 'dev_b' });
    const failedCloud = cloudDevice({
      defaultCwd: '/workspace',
      deviceId: 'dev_failed',
      managedPhase: 'failed',
    });

    deviceStore.current.setState({
      deviceListMap: { all: [device('dev_a', '/home/a'), sleepingCloud, failedCloud] },
    });

    const { result, rerender } = renderHook(() => useTerminalTarget('tpc_1', 'agt_1'));

    expect(result.current.targets.map((t) => t.deviceId)).toEqual(['dev_a', 'dev_b']);
    expect(result.current.targetDeviceId).toBe('dev_b');
    expect(result.current.canSpawn).toBe(false);
    expect(result.current.wakeState).toBe('cloud-waking');
    expect(wakeHook).toHaveBeenLastCalledWith('dev_b');

    // Once the cloud host wakes and comes online, spawning is unblocked.
    act(() => {
      deviceStore.current.setState({
        deviceListMap: {
          all: [
            device('dev_a', '/home/a'),
            { ...sleepingCloud, managedPhase: 'running', online: true },
          ],
        },
      });
    });
    rerender();

    expect(result.current.canSpawn).toBe(true);
    expect(result.current.wakeState).toBeUndefined();
    expect(wakeHook).toHaveBeenLastCalledWith('');
  });

  it('defers creating a new tab when picking a sleeping cloud host while tabs are open, then opens it once awake', () => {
    const sleepingCloud = cloudDevice();

    deviceStore.current.setState({
      deviceListMap: { all: [device('dev_b', '/home/b'), sleepingCloud] },
    });
    useChatTerminalStore.setState({
      tabsByTopic: {
        tpc_1: [{ activePaneId: 'p1', id: 'p1', panes: [{ flex: 1, id: 'p1' }], title: 'b' }],
      },
    });

    const { result, rerender } = renderHook(() => useTerminalTarget('tpc_1', 'agt_1'));

    act(() => result.current.selectTarget('dev_cloud'));

    expect(createTab).not.toHaveBeenCalled();
    expect(result.current.targetDeviceId).toBe('dev_cloud');
    expect(result.current.canSpawn).toBe(false);
    expect(result.current.wakeState).toBe('cloud-waking');

    // Cloud host finishes waking up.
    act(() => {
      deviceStore.current.setState({
        deviceListMap: {
          all: [
            device('dev_b', '/home/b'),
            { ...sleepingCloud, managedPhase: 'running', online: true },
          ],
        },
      });
    });
    rerender();

    expect(createTab).toHaveBeenCalledTimes(1);
    expect(createTab).toHaveBeenCalledWith('tpc_1', '/cloud/home', 'dev_cloud', 'workspace');
  });

  it('cancels the deferred spawn if the user switches to another target before wake finishes', () => {
    const sleepingCloud = cloudDevice();

    deviceStore.current.setState({
      deviceListMap: {
        all: [device('dev_a', '/home/a'), device('dev_b', '/home/b'), sleepingCloud],
      },
    });
    useChatTerminalStore.setState({
      tabsByTopic: {
        tpc_1: [{ activePaneId: 'p1', id: 'p1', panes: [{ flex: 1, id: 'p1' }], title: 'b' }],
      },
    });

    const { result, rerender } = renderHook(() => useTerminalTarget('tpc_1', 'agt_1'));

    act(() => result.current.selectTarget('dev_cloud'));
    expect(createTab).not.toHaveBeenCalled();

    // User switches to an online device while cloud host is still waking.
    act(() => result.current.selectTarget('dev_a'));
    expect(createTab).toHaveBeenCalledTimes(1);
    expect(createTab).toHaveBeenCalledWith('tpc_1', '/home/a', 'dev_a');

    // Cloud host later comes online; should not open an unwanted tab.
    act(() => {
      deviceStore.current.setState({
        deviceListMap: {
          all: [
            device('dev_a', '/home/a'),
            device('dev_b', '/home/b'),
            { ...sleepingCloud, managedPhase: 'running', online: true },
          ],
        },
      });
    });
    rerender();

    expect(createTab).toHaveBeenCalledTimes(1);
  });

  it('keeps a visible failure state when a selected cloud host enters a failed phase during wake', () => {
    const sleepingCloud = cloudDevice();

    deviceStore.current.setState({
      deviceListMap: { all: [device('dev_b', '/home/b'), sleepingCloud] },
    });
    useChatTerminalStore.setState({
      tabsByTopic: {
        tpc_1: [{ activePaneId: 'p1', id: 'p1', panes: [{ flex: 1, id: 'p1' }], title: 'b' }],
      },
    });

    const { result, rerender } = renderHook(() => useTerminalTarget('tpc_1', 'agt_1'));

    act(() => result.current.selectTarget('dev_cloud'));
    expect(result.current.wakeState).toBe('cloud-waking');
    expect(result.current.retryWake).toBe(wakeRetry);

    // Refresh reports the cloud host transitioned into `failed` while polling.
    act(() => {
      deviceStore.current.setState({
        deviceListMap: {
          all: [device('dev_b', '/home/b'), cloudDevice({ managedPhase: 'failed' })],
        },
      });
    });
    rerender();

    expect(result.current.targetDeviceId).toBe('dev_cloud');
    expect(result.current.targetDevice?.friendlyName).toBe('Dev');
    expect(result.current.canSpawn).toBe(false);
    expect(result.current.wakeState).toBe('cloud-wake-failed');
    expect(result.current.retryWake).toBeUndefined();
    expect(wakeHook).toHaveBeenLastCalledWith('');

    // Even if it later recovers on its own, the canceled deferred spawn does not fire unexpectedly.
    act(() => {
      deviceStore.current.setState({
        deviceListMap: {
          all: [device('dev_b', '/home/b'), cloudDevice({ managedPhase: 'running', online: true })],
        },
      });
    });
    rerender();

    expect(createTab).not.toHaveBeenCalled();
  });

  it('exposes retryWake when a wakeable cloud host fails to wake transiently', () => {
    wakeHook.mockImplementation((deviceId: string) => ({
      deviceName: deviceId ? 'Dev' : undefined,
      retry: wakeRetry,
      sleeping: false,
      status: deviceId ? 'failed' : 'ready',
    }));
    const sleepingCloud = cloudDevice({ defaultCwd: '/workspace', deviceId: 'dev_b' });
    deviceStore.current.setState({
      deviceListMap: { all: [device('dev_a', '/home/a'), sleepingCloud] },
    });

    const { result } = renderHook(() => useTerminalTarget('tpc_1', 'agt_1'));

    expect(result.current.canSpawn).toBe(false);
    expect(result.current.wakeState).toBe('cloud-wake-failed');
    expect(result.current.retryWake).toBe(wakeRetry);
  });
});
