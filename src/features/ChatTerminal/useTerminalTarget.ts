import { isDesktop } from '@lobechat/const';
import type { DeviceListItem } from '@lobechat/types';
import { useMemo } from 'react';

import { isCurrentMachineDevice, useCurrentMachine } from '@/features/DeviceManager/devicePicker';
import { resolveTargetDeviceId } from '@/helpers/agentWorkingDirectory';
import { resolveExecutionTarget } from '@/helpers/executionTarget';
import { useIsGatewayModeEnabled } from '@/helpers/gatewayMode';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useEffectiveWorkingDirectory } from '@/hooks/useEffectiveWorkingDirectory';
import {
  canHostTerminal,
  deviceSelectors,
  loopDeviceSelectors,
  useDeviceStore,
} from '@/store/device';
import { useElectronStore } from '@/store/electron';

import { useChatTerminalStore } from './store';
import {
  LOCAL_TARGET,
  resolveTerminalCwd,
  resolveTerminalDevice,
  type TerminalRoute,
  terminalRoute,
} from './targetOptions';

interface TerminalTarget {
  /** Whether the next shell's target is final, so the first one may open */
  canSpawn: boolean;
  /** Directory a shell opened on the current target starts in */
  cwd?: string;
  route: [] | [TerminalRoute];
  /** Point the topic at another target (`LOCAL_TARGET` for this machine) and open a shell there */
  selectTarget: (next: string) => void;
  /** Where the next shell runs; `undefined` is this machine */
  targetDeviceId?: string;
  /** Devices that can host a terminal right now */
  targets: DeviceListItem[];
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

  const {
    agencyConfig,
    deviceEngine: engine,
    isPreferenceLoading,
    workspaceScoped,
  } = useEffectiveAgencyConfig(agentId);
  const deviceRoutingAvailable = useIsGatewayModeEnabled(agentId) || !!engine;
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
  const { error: deviceListError } = useDeviceStore((s) => s.useFetchDevices)(true, { engine });
  const selectors = engine ? loopDeviceSelectors : deviceSelectors;
  const devices = useDeviceStore(selectors.deviceList);
  const deviceListConfirmed = useDeviceStore(selectors.isDeviceListConfirmed);
  // Only devices that can actually open a shell. An offline row, or one whose
  // live connections are all from a desktop without terminal support, answers
  // a terminal RPC with a refusal — offering it would fail the session the
  // moment it is claimed. This desktop's own row is "this machine" already.
  const currentMachine = useCurrentMachine();
  const targets = useMemo(
    () =>
      devices.filter(
        (device) =>
          canHostTerminal(device) && !(isDesktop && isCurrentMachineDevice(device, currentMachine)),
      ),
    [devices, currentMachine],
  );
  const { deviceId: targetDeviceId, ready: canSpawn } = resolveTerminalDevice({
    configLoading: isPreferenceLoading,
    listSettled: deviceListConfirmed || !!deviceListError,
    localAvailable: isDesktop,
    pick: devicePick,
    targets,
    topicDeviceId,
  });

  const effectiveWorkingDirectory = useEffectiveWorkingDirectory(agentId);
  const workingDirectoryDeviceId = resolveTargetDeviceId(agencyConfig, currentDeviceId, {
    workspaceScoped,
  });
  // Subscribed so `cwd` follows edits to the target's default directory.
  const targetDefaultCwd = useDeviceStore(selectors.getDeviceDefaultCwd(targetDeviceId));
  const cwdFor = (deviceId: string | undefined, deviceDefaultCwd?: string | null) =>
    resolveTerminalCwd({
      deviceDefaultCwd,
      terminalDeviceId: deviceId ?? currentDeviceId,
      workingDirectory: effectiveWorkingDirectory,
      workingDirectoryDeviceId,
    });

  /**
   * Existing shells keep running where they started, so open one on the new
   * target — otherwise picking a device looks like it did nothing.
   */
  const selectTarget = (next: string) => {
    const deviceId = next === LOCAL_TARGET ? undefined : next;
    const selected = targets.find((item) => item.deviceId === deviceId);
    if (engine && deviceId && !selected) return;
    setTerminalDevice(topicKey, deviceId);
    // `cwd` belongs to the previous target until the next render, so resolve
    // the directory for the device being switched to.
    const nextDefaultCwd = selectors.getDeviceDefaultCwd(deviceId)(useDeviceStore.getState());
    void createTab(
      topicKey,
      cwdFor(deviceId, nextDefaultCwd),
      deviceId,
      ...terminalRoute(engine, selected),
    );
  };

  const selected = targets.find((item) => item.deviceId === targetDeviceId);
  return {
    canSpawn: canSpawn && !(engine && targetDeviceId && !selected),
    route: terminalRoute(engine, selected),
    cwd: cwdFor(targetDeviceId, targetDefaultCwd),
    selectTarget,
    targetDeviceId,
    targets,
  };
};
