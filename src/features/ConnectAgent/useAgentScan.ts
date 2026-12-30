import type {
  ExternalAgentListing,
  HeterogeneousAgentScanMap,
  HeterogeneousAgentScanStatus,
  HeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import type { DeviceListItem } from '@lobechat/types';
import { isWakeableManagedDevice } from '@lobechat/types';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { wakeManagedDeviceAndWait } from '@/features/ChatInput/ControlBar/reconnectDevice';
import { useClientDataSWR } from '@/libs/swr';
import { deviceService } from '@/services/device';
import { binaryService } from '@/services/electron/binary';
import { useDeviceList } from '@/store/device/useDeviceList';

import { CONNECTABLE_PROVIDERS } from './providers';

/**
 * Where the wizard scans for installed agents: the local desktop machine
 * (agents run as desktop subprocesses) or a gateway-connected device.
 */
export type ScanTarget = { device: DeviceListItem; kind: 'device' } | { kind: 'local' };

export interface AgentScanState {
  agents: HeterogeneousAgentScanMap | null;
  error?: string;
  /** External agents registered on the scanned device (device scans only). */
  externalAgents?: ExternalAgentListing[];
  status: 'error' | 'idle' | 'scanning' | 'success';
}

const IDLE: AgentScanState = { agents: null, status: 'idle' };

export interface ScanLocalOptions {
  /** Called as each agent settles, so the list can fill in before the slowest one. */
  onAgent?: (type: HeterogeneousAgentType, status: HeterogeneousAgentScanStatus) => void;
  /** The user asked to look again: refresh everything, including stopped WSL distros. */
  rescan?: boolean;
}

/**
 * Local scans probe every connectable agent through the desktop binary detector.
 * Although OpenClaw and Hermes use the gateway execution path, they are installed
 * on and selected from this machine just like the coding-agent CLIs.
 *
 * All probes share one scan id, so the desktop refreshes PATH and WSL once for
 * the whole scan rather than once per agent.
 */
export const scanLocal = async ({
  onAgent,
  rescan = false,
}: ScanLocalOptions = {}): Promise<HeterogeneousAgentScanMap> => {
  const scan = { id: crypto.randomUUID(), rescan };
  const entries = await Promise.all(
    CONNECTABLE_PROVIDERS.map(async (provider) => {
      let entry: HeterogeneousAgentScanStatus;
      try {
        const status = await binaryService.detectHeterogeneousAgentCommand({
          agentType: provider.type,
          command: provider.command ?? provider.type,
          scan,
        });
        entry = {
          available: status.available,
          ...(status.error ? { reason: status.error } : undefined),
          version: status.version,
        };
      } catch (error) {
        entry = {
          available: false,
          reason: error instanceof Error ? error.message : String(error),
        };
      }
      onAgent?.(provider.type, entry);
      return [provider.type, entry] as const;
    }),
  );
  return Object.fromEntries(entries);
};

const scanTargetKey = (target: ScanTarget | null) => {
  if (!target) return null;
  // Same key as the device page's agent runtimes, so either surface reuses the other's probe.
  return target.kind === 'local'
    ? ['connectAgent/localScan']
    : ['device/agentScan', target.device.deviceId];
};

/**
 * The agent inventory of the picked target. Keyed by target, so picking one
 * (or opening the wizard on one) scans it; `rescan` re-probes in place.
 */
export const useAgentScan = (target: ScanTarget | null) => {
  const [partial, setPartial] = useState<HeterogeneousAgentScanMap | null>(null);
  const rescanRequested = useRef(false);
  const scanGeneration = useRef(0);
  const { t } = useTranslation('device');
  const { data: devices, mutate: refreshDevices } = useDeviceList();
  const { data, error, isValidating, mutate } = useClientDataSWR(
    scanTargetKey(target),
    async (): Promise<{
      agents: HeterogeneousAgentScanMap | null;
      error?: string;
      externalAgents?: ExternalAgentListing[];
    }> => {
      const generation = ++scanGeneration.current;
      const rescan = rescanRequested.current;
      rescanRequested.current = false;
      if (target?.kind !== 'device') {
        setPartial({});
        const onAgent: ScanLocalOptions['onAgent'] = (type, status) => {
          if (scanGeneration.current === generation)
            setPartial((current) => ({ ...current, [type]: status }));
        };
        return { agents: await scanLocal({ onAgent, rescan }) };
      }
      setPartial(null);

      const { deviceId, scope } = target.device;
      const device =
        devices?.find((d) => d.deviceId === deviceId && d.scope === scope) ?? target.device;
      if (isWakeableManagedDevice(device)) {
        const outcome = await wakeManagedDeviceAndWait(device, {
          refreshDevices,
          wakeManagedDevice: (input) => deviceService.wakeManagedDevice(input),
        });
        if (outcome !== 'connected')
          return { agents: null, error: t('workingDirectory.deviceWakeSlow') };
      }

      return deviceService.scanAgents({ deviceId });
    },
    // Only an explicit rescan re-probes: it also clears the picked runtimes, which
    // a silent refresh (focus, reconnect, retry) would leave pointing at stale rows.
    { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false },
  );

  const state = useMemo<AgentScanState>(() => {
    if (!target) return IDLE;
    if (isValidating) {
      return { agents: target.kind === 'local' ? partial : null, status: 'scanning' };
    }
    const failure = error ? (error instanceof Error ? error.message : String(error)) : data?.error;
    if (failure) return { agents: null, error: failure, status: 'error' };
    if (!data) return { agents: null, status: 'scanning' };
    return { agents: data.agents, externalAgents: data.externalAgents, status: 'success' };
  }, [data, error, isValidating, partial, target]);

  const rescan = useCallback(() => {
    rescanRequested.current = target?.kind === 'local';
    void mutate();
  }, [mutate, target?.kind]);

  return { rescan, state };
};
