import { isDesktop } from '@lobechat/const';
import type { DeviceListItem } from '@lobechat/types';

import { gatewayConnectionService } from '@/services/electron/gatewayConnection';
import { useUserStore } from '@/store/user';

import { resolveConnectTargetPlan } from './deviceListState';
import type { ConnectableProvider } from './providers';
import type { ScanTarget } from './useAgentScan';

export const resolveConnectPlan = async ({
  activeWorkspaceId,
  currentDeviceId,
  localRow,
  target,
}: {
  activeWorkspaceId?: string | null;
  currentDeviceId?: string | null;
  localRow?: DeviceListItem;
  target: ScanTarget;
}) => {
  let resolvedLocalDeviceId =
    target.kind === 'local' ? (currentDeviceId ?? localRow?.deviceId) : undefined;
  if (target.kind === 'local' && !resolvedLocalDeviceId && isDesktop) {
    resolvedLocalDeviceId = (await gatewayConnectionService.getDeviceInfo().catch(() => undefined))
      ?.deviceId;
  }

  return resolveConnectTargetPlan({
    activeWorkspaceId: activeWorkspaceId ?? undefined,
    localDeviceId: resolvedLocalDeviceId ?? undefined,
    localRow,
    target,
  });
};

export const persistWorkspaceDeviceOverrides = async (
  created: Array<{ agentId: string; provider: ConnectableProvider }>,
  deviceId: string,
) => {
  const { updateWorkspaceUserPreference, workspaceUserPreference } = useUserStore.getState();
  const overrideEntries = created.map(({ agentId, provider }) => [
    agentId,
    {
      boundDeviceId: deviceId,
      executionTarget: provider.kind === 'external' ? ('device' as const) : ('local' as const),
    },
  ]);

  await updateWorkspaceUserPreference({
    agentDeviceOverrides: {
      ...workspaceUserPreference.agentDeviceOverrides,
      ...Object.fromEntries(overrideEntries),
    },
  });
};
