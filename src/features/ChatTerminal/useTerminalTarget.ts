import { isDesktop } from '@lobechat/const';
import {
  type DeviceListItem,
  type DeviceScope,
  isManagedCloudDevice,
  isWakeableManagedDevice,
} from '@lobechat/types';
import { useEffect, useMemo, useState } from 'react';

import { isCurrentMachineDevice, useCurrentMachine } from '@/features/DeviceManager/devicePicker';
import {
  type ManagedDeviceWakeStateKind,
  resolveManagedDeviceWakeState,
} from '@/features/WorkingDirectory/sources/managedDeviceWakeState';
import { useManagedDeviceWake } from '@/features/WorkingDirectory/sources/useManagedDeviceWake';
import { resolveTargetDeviceId } from '@/helpers/agentWorkingDirectory';
import { resolveExecutionTarget } from '@/helpers/executionTarget';
import { useIsGatewayModeEnabled } from '@/helpers/gatewayMode';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useEffectiveWorkingDirectory } from '@/hooks/useEffectiveWorkingDirectory';
import { useTurnBinding } from '@/hooks/useTurnBinding';
import { useChatStore } from '@/store/chat';
import {
  canHostTerminal,
  canSelectTerminalTarget,
  deviceSelectors,
  useDeviceStore,
} from '@/store/device';
import { useElectronStore } from '@/store/electron';

import { useChatTerminalStore } from './store';
import { LOCAL_TARGET, resolveTerminalCwd, resolveTerminalDevice } from './targetOptions';

interface TerminalTarget {
  /** Whether the next shell's target is final and ready to open a PTY */
  canSpawn: boolean;
  /** Directory a shell opened on the current target starts in */
  cwd?: string;
  /** Retry waking a sleeping managed cloud device; omitted when the device cannot be woken */
  retryWake?: () => void;
  /** Point the topic at another target (`LOCAL_TARGET` for this machine) and open a shell there */
  selectTarget: (next: string) => void;
  /** Selected remote device row, when known */
  targetDevice?: DeviceListItem;
  /** Where the next shell runs; `undefined` is this machine */
  targetDeviceId?: string;
  /** Display name of the selected remote device, for wake status copy */
  targetDeviceName?: string;
  /** Devices that can host a terminal now or wake to host one */
  targets: DeviceListItem[];
  /** Scope of the selected remote device, so personal devices stay reachable inside a workspace */
  targetScope?: DeviceScope;
  /** Wake or offline status when the selected target cannot open a shell */
  wakeState?: ManagedDeviceWakeStateKind;
}

/**
 * Where a topic's terminals open and which directory they start in.
 *
 * The default follows the device the conversation runs on — the same
 * resolution the chat input's device picker shows — so the shell lands next to
 * the agent's files. A pick in the terminal's own picker overrides it.
 */
export const useTerminalTarget = (topicKey: string, agentId?: string): TerminalTarget => {
  const currentDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);
  const createTab = useChatTerminalStore((s) => s.createTab);
  const devicePick = useChatTerminalStore((s) => s.devicePickByTopic[topicKey]);
  const setTerminalDevice = useChatTerminalStore((s) => s.setTerminalDevice);

  const { agencyConfig, isPreferenceLoading, workspaceScoped } = useEffectiveAgencyConfig(agentId);
  const go = useTurnBinding(
    agentId,
    useChatStore((s) => s.activeTopicId),
  );
  const deviceRoutingAvailable = useIsGatewayModeEnabled(agentId) || go;
  const executionTarget = resolveExecutionTarget(agencyConfig, {
    clientExecutionAvailable: isDesktop,
    deviceRoutingAvailable,
    isHetero: !!agencyConfig?.heterogeneousProvider?.type,
    workspaceScoped,
  });
  const boundDeviceId = executionTarget === 'device' ? agencyConfig?.boundDeviceId : undefined;
  // Bound to this very desktop: its own PTY is the same machine, minus a gateway hop.
  const topicDeviceId = isDesktop && boundDeviceId === currentDeviceId ? undefined : boundDeviceId;

  // The panel shell only fetches the list on the web; desktop needs it here to
  // follow a topic bound to a remote device.
  const { error: deviceListError } = useDeviceStore((s) => s.useFetchDevices)(true);
  const devices = useDeviceStore(deviceSelectors.deviceList);
  const deviceListConfirmed = useDeviceStore(deviceSelectors.isDeviceListConfirmed);
  // Devices that can open a shell right now, plus sleeping managed cloud
  // devices that wake on demand. An ordinary offline row, or one whose live
  // connections are all from a desktop without terminal support, answers a
  // terminal RPC with a refusal. This desktop's own row is "this machine" already.
  const currentMachine = useCurrentMachine();
  const targets = useMemo(
    () =>
      devices.filter(
        (device) =>
          canSelectTerminalTarget(device) &&
          !(isDesktop && isCurrentMachineDevice(device, currentMachine)),
      ),
    [devices, currentMachine],
  );
  const { deviceId: targetDeviceId, ready: targetResolved } = resolveTerminalDevice({
    configLoading: isPreferenceLoading,
    listSettled: deviceListConfirmed || !!deviceListError,
    localAvailable: isDesktop,
    pick: devicePick,
    targets,
    topicDeviceId,
  });

  const targetDevice = useMemo(
    () =>
      targetDeviceId ? devices.find((device) => device.deviceId === targetDeviceId) : undefined,
    [devices, targetDeviceId],
  );
  // Wake a sleeping managed cloud device as soon as the panel targets it; an
  // empty id keeps the hook idle for online, unwakeable, or local targets.
  const targetNeedsWake = targetResolved && !!targetDevice && isWakeableManagedDevice(targetDevice);
  const wake = useManagedDeviceWake(targetNeedsWake ? targetDevice.deviceId : '');
  const targetUnwakeableCloud =
    targetResolved &&
    deviceListConfirmed &&
    !!targetDevice &&
    !targetDevice.online &&
    isManagedCloudDevice(targetDevice) &&
    !isWakeableManagedDevice(targetDevice);
  // Keep a visible failure/offline state even after a cloud host transitions
  // into an unwakeable phase (e.g. `failed` or `deleting`) or a picked device
  // drops offline, so the panel never hides why the shell did not open.
  const wakeState = targetUnwakeableCloud
    ? 'cloud-wake-failed'
    : targetResolved && targetDevice && !canHostTerminal(targetDevice)
      ? resolveManagedDeviceWakeState({
          device: targetDevice,
          deviceConfirmed: deviceListConfirmed,
          wake,
        })
      : undefined;
  const targetReady = !targetDeviceId || (!!targetDevice && canHostTerminal(targetDevice));
  const canSpawn = targetResolved && targetReady;

  const effectiveWorkingDirectory = useEffectiveWorkingDirectory(agentId);
  const workingDirectoryDeviceId = resolveTargetDeviceId(agencyConfig, currentDeviceId, {
    workspaceScoped,
  });
  // Subscribed so `cwd` follows edits to the target's default directory.
  const targetDefaultCwd = useDeviceStore(deviceSelectors.getDeviceDefaultCwd(targetDeviceId));
  const cwdFor = (deviceId: string | undefined, deviceDefaultCwd?: string | null) =>
    resolveTerminalCwd({
      deviceDefaultCwd,
      terminalDeviceId: deviceId ?? currentDeviceId,
      workingDirectory: effectiveWorkingDirectory,
      workingDirectoryDeviceId,
    });
  const cwd = cwdFor(targetDeviceId, targetDefaultCwd);

  // When the user picks a sleeping cloud host while other tabs are already open,
  // hold the new-tab request until the machine wakes and comes online.
  const [pendingSpawn, setPendingSpawn] = useState<{ deviceId: string; topicKey: string }>();

  useEffect(() => {
    if (!pendingSpawn) return;
    if (pendingSpawn.topicKey !== topicKey || pendingSpawn.deviceId !== targetDeviceId) {
      setPendingSpawn(undefined);
      return;
    }
    // Drop the deferred spawn if the cloud host entered an unwakeable phase.
    if (targetUnwakeableCloud) {
      setPendingSpawn(undefined);
      return;
    }
    if (!targetDevice || !canHostTerminal(targetDevice)) return;
    setPendingSpawn(undefined);
    // When no tab is open yet, Content's initial-tab effect opens the first
    // shell as soon as `canSpawn` becomes true — skip to avoid a duplicate tab.
    const hasTabs = (useChatTerminalStore.getState().tabsByTopic[topicKey]?.length ?? 0) > 0;
    if (!hasTabs) return;
    if (targetDevice.scope) {
      void createTab(topicKey, cwd, targetDevice.deviceId, targetDevice.scope);
    } else {
      void createTab(topicKey, cwd, targetDevice.deviceId);
    }
  }, [createTab, cwd, pendingSpawn, targetDevice, targetDeviceId, targetUnwakeableCloud, topicKey]);

  /**
   * Existing shells keep running where they started, so open one on the new
   * target — otherwise picking a device looks like it did nothing. A sleeping
   * cloud host cannot answer a terminal RPC yet, so queue the tab until it wakes.
   */
  const selectTarget = (next: string) => {
    const deviceId = next === LOCAL_TARGET ? undefined : next;
    setTerminalDevice(topicKey, deviceId);
    const state = useDeviceStore.getState();
    const nextDevice = deviceId ? deviceSelectors.getDeviceById(deviceId)(state) : undefined;
    if (deviceId && nextDevice && !canHostTerminal(nextDevice)) {
      setPendingSpawn({ deviceId, topicKey });
      return;
    }
    setPendingSpawn(undefined);
    // `cwd` belongs to the previous target until the next render, so resolve
    // the directory for the device being switched to.
    const nextDefaultCwd = nextDevice?.defaultCwd ?? undefined;
    if (nextDevice?.scope) {
      void createTab(topicKey, cwdFor(deviceId, nextDefaultCwd), deviceId, nextDevice.scope);
    } else {
      void createTab(topicKey, cwdFor(deviceId, nextDefaultCwd), deviceId);
    }
  };

  return {
    canSpawn,
    cwd,
    retryWake: targetNeedsWake ? wake.retry : undefined,
    selectTarget,
    targetDevice,
    targetDeviceId,
    targetDeviceName:
      wake.deviceName ?? (targetDevice?.friendlyName || targetDevice?.hostname || undefined),
    targetScope: targetDevice?.scope,
    targets,
    wakeState,
  };
};
