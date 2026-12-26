import { isDesktop } from '@lobechat/const';
import type { DeviceExecutionTarget, WorkingDirEntry } from '@lobechat/types';
import { getWorkingDirEffectivePath, getWorkingDirSourcePath } from '@lobechat/types';
import { useCallback } from 'react';

import { useMigrateDeviceRecents } from '@/features/ChatInput/ControlBar/useMigrateDeviceRecents';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useDeviceList, useDeviceStore } from '@/store/device';
import { getElectronStoreState, useElectronStore } from '@/store/electron';

import {
  normalizeDefaultWorkingDirEntry,
  resolveAgentDefaultWorkingDirectoryState,
  toDefaultWorkingDirConfig,
} from './agentDefaultWorkingDirectory';
import type { ExecutionScope } from './executionScope';

export interface UseAgentDefaultWorkingDirectoryParams {
  agentId: string;
  deviceId?: string;
  executionScope?: ExecutionScope;
  isPending: boolean;
  isSelectable: boolean;
  target?: DeviceExecutionTarget;
}

export const useAgentDefaultWorkingDirectory = ({
  agentId,
  deviceId,
  executionScope,
  isPending,
  isSelectable,
  target,
}: UseAgentDefaultWorkingDirectoryParams) => {
  useMigrateDeviceRecents();

  const { allowed: canEditAgent } = usePermission('edit_own_content');
  const agencyConfig = useAgentStore(agentByIdSelectors.getAgencyConfigById(agentId));
  const isWorkspaceAgent = useAgentStore((s) => Boolean(s.agentMap[agentId]?.workspaceId));
  const legacyAgentWorkingDirectory = useAgentStore(
    (s) => s.localAgentWorkingDirectoryMap[agentId],
  );
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const updateAgentRuntimeEnvConfigById = useAgentStore((s) => s.updateAgentRuntimeEnvConfigById);

  const { data: devices, isConfirmed } = useDeviceList();
  const recordPickedWorkingDir = useDeviceStore((s) => s.recordPickedWorkingDir);
  const currentDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);

  const state = resolveAgentDefaultWorkingDirectoryState({
    agencyConfig,
    canEditAgent,
    currentDeviceId,
    devices,
    executionScope,
    isConfirmedDevices: isConfirmed,
    isDesktop,
    isPending,
    isTargetSelectable: isSelectable,
    isWorkspaceAgent,
    legacyAgentWorkingDirectory,
    panelDeviceId: deviceId,
    panelTarget: target,
  });

  const isHetero = Boolean(agencyConfig?.heterogeneousProvider);

  const commit = useCallback(
    async (entry: WorkingDirEntry) => {
      if (state.disabled) return;
      const normalized = normalizeDefaultWorkingDirEntry(entry);
      const effectivePath = getWorkingDirEffectivePath(normalized);
      if (!normalized || !effectivePath) return;

      const writeDeviceId =
        state.targetDeviceId ??
        (state.isLocalDevice ? await getElectronStoreState().resolveGatewayDeviceId() : undefined);
      const sessionCwd = isHetero ? getWorkingDirSourcePath(normalized) : effectivePath;

      if (writeDeviceId) {
        await recordPickedWorkingDir(writeDeviceId, normalized);
      }

      const writePersonalSlot = isWorkspaceAgent ? state.usesPersonalSlot : !writeDeviceId;

      if (writePersonalSlot || !writeDeviceId) {
        await updateAgentRuntimeEnvConfigById(agentId, {
          workingDirectory: sessionCwd || undefined,
        });
        return;
      }

      await updateAgentConfigById(
        agentId,
        {
          agencyConfig: {
            workingDirByDevice: {
              [writeDeviceId]: toDefaultWorkingDirConfig(normalized),
            },
          },
        },
        { replaceWorkingDirDeviceIds: [writeDeviceId] },
      );
    },
    [
      agentId,
      isHetero,
      isWorkspaceAgent,
      state.disabled,
      state.isLocalDevice,
      state.targetDeviceId,
      state.usesPersonalSlot,
      updateAgentConfigById,
      updateAgentRuntimeEnvConfigById,
      recordPickedWorkingDir,
    ],
  );

  const clear = useCallback(async () => {
    if (state.disabled) return;

    // Local only, and first, so it never shows through while the write below is
    // in flight.
    if (
      (state.usesPersonalSlot || (!isWorkspaceAgent && state.isLocalDevice)) &&
      legacyAgentWorkingDirectory
    ) {
      await updateAgentRuntimeEnvConfigById(agentId, { workingDirectory: undefined });
    }

    if (
      !state.usesPersonalSlot &&
      state.targetDeviceId &&
      agencyConfig?.workingDirByDevice?.[state.targetDeviceId]
    ) {
      await updateAgentConfigById(
        agentId,
        { agencyConfig: { workingDirByDevice: { [state.targetDeviceId]: undefined } } },
        { replaceWorkingDirDeviceIds: [state.targetDeviceId] },
      );
    }
  }, [
    agencyConfig?.workingDirByDevice,
    agentId,
    isWorkspaceAgent,
    legacyAgentWorkingDirectory,
    state.disabled,
    state.isLocalDevice,
    state.targetDeviceId,
    state.usesPersonalSlot,
    updateAgentConfigById,
    updateAgentRuntimeEnvConfigById,
  ]);

  return {
    ...state,
    clear,
    commit,
  };
};
