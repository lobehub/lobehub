import type {
  DeviceExecutionTarget,
  DeviceListItem,
  LobeAgentAgencyConfig,
  WorkingDirConfig,
  WorkingDirEntry,
} from '@lobechat/types';
import { getWorkingDirSourcePath } from '@lobechat/types';

import { getWorkingDirectoryPathString } from '@/helpers/workingDirectoryPath';

import type { ExecutionScope } from './executionScope';

export interface ResolveAgentDefaultWorkingDirectoryParams {
  agencyConfig?: LobeAgentAgencyConfig;
  canEditAgent: boolean;
  currentDeviceId?: string;
  devices?: DeviceListItem[];
  executionScope?: ExecutionScope;
  isConfirmedDevices?: boolean;
  isDesktop: boolean;
  isPending: boolean;
  isTargetSelectable: boolean;
  isWorkspaceAgent: boolean;
  legacyAgentWorkingDirectory?: string;
  panelDeviceId?: string;
  panelTarget?: DeviceExecutionTarget;
}

export interface AgentDefaultWorkingDirectoryState {
  deviceDefaultCwd?: string;
  disabled: boolean;
  hasClearableSelection: boolean;
  isLocalDevice: boolean;
  selectedDir?: string;
  targetDeviceId?: string;
  usesPersonalSlot: boolean;
  visible: boolean;
}

const HIDDEN_STATE: AgentDefaultWorkingDirectoryState = {
  disabled: true,
  hasClearableSelection: false,
  isLocalDevice: false,
  usesPersonalSlot: false,
  visible: false,
};

export const normalizeDefaultWorkingDirEntry = (
  entry: WorkingDirEntry,
): WorkingDirEntry | undefined => {
  const path = entry.path.trim();
  if (!path) return undefined;

  const activeWorktree = entry.git?.activeWorktree?.trim();
  const branch = entry.git?.branch?.trim();
  const next: WorkingDirEntry = { ...entry, path };

  if (entry.git) {
    const git = { ...entry.git };
    if (activeWorktree) git.activeWorktree = activeWorktree;
    else delete git.activeWorktree;

    if (branch) git.branch = branch;
    else delete git.branch;

    if (Object.keys(git).length > 0) next.git = git;
    else delete next.git;
  }

  return next;
};

export const toDefaultWorkingDirConfig = (entry: WorkingDirEntry): WorkingDirConfig => ({
  ...(entry.environmentId ? { environmentId: entry.environmentId } : {}),
  ...(entry.git ? { git: entry.git } : {}),
  path: entry.path,
  ...(entry.repoType ? { repoType: entry.repoType } : {}),
});

/**
 * Resolve the Agent-level default working directory state for the machine
 * currently selected on the Environment settings page.
 *
 * - Concrete device targets (`local` on desktop, or `device` with a `deviceId`)
 *   expose the Agent's per-device default directory (`workingDirByDevice`).
 * - Dynamic or ephemeral targets (`auto`, `sandbox`, `none`, unset) have no
 *   fixed host directory and stay hidden.
 * - Workspace Agents forbid personal-device keys in `workingDirByDevice`, so a
 *   personal-desktop target routes to the per-user local slot on that desktop
 *   and stays hidden from web or other machines.
 */
export const resolveAgentDefaultWorkingDirectoryState = ({
  agencyConfig,
  canEditAgent,
  currentDeviceId,
  devices,
  executionScope,
  isConfirmedDevices = false,
  isDesktop,
  isPending,
  isTargetSelectable,
  isWorkspaceAgent,
  legacyAgentWorkingDirectory,
  panelDeviceId,
  panelTarget,
}: ResolveAgentDefaultWorkingDirectoryParams): AgentDefaultWorkingDirectoryState => {
  const hasLocalTarget = panelTarget === 'local' && isDesktop;
  const hasDeviceTarget = panelTarget === 'device' && Boolean(panelDeviceId);

  if (!hasLocalTarget && !hasDeviceTarget) return HIDDEN_STATE;

  const targetDeviceId = hasDeviceTarget
    ? panelDeviceId
    : currentDeviceId || (!isWorkspaceAgent ? agencyConfig?.boundDeviceId : undefined);
  const targetDevice = targetDeviceId
    ? devices?.find((d) => d.deviceId === targetDeviceId)
    : undefined;
  const isLocalDevice =
    isDesktop &&
    (hasLocalTarget ||
      (Boolean(targetDeviceId) && Boolean(currentDeviceId) && targetDeviceId === currentDeviceId));

  const usesPersonalSlot = isWorkspaceAgent
    ? hasLocalTarget || targetDevice?.scope === 'personal' || (isConfirmedDevices && !targetDevice)
    : !targetDeviceId;

  if (usesPersonalSlot && !isLocalDevice) return HIDDEN_STATE;

  const deviceDefaultCwd = getWorkingDirectoryPathString(targetDevice?.defaultCwd);
  const legacyPath = getWorkingDirectoryPathString(legacyAgentWorkingDirectory);

  let selectedDir: string | undefined;
  let hasClearableSelection: boolean;

  if (usesPersonalSlot) {
    selectedDir = legacyPath || deviceDefaultCwd;
    hasClearableSelection = Boolean(legacyPath);
  } else {
    const rawAgentChoice = targetDeviceId
      ? agencyConfig?.workingDirByDevice?.[targetDeviceId]
      : undefined;
    const agentChoicePath = getWorkingDirectoryPathString(getWorkingDirSourcePath(rawAgentChoice));
    const fallbackLegacy = !isWorkspaceAgent && isLocalDevice ? legacyPath : undefined;
    selectedDir = agentChoicePath || fallbackLegacy || deviceDefaultCwd;
    hasClearableSelection = Boolean(agentChoicePath || fallbackLegacy);
  }

  const scopeBlocked = Boolean(executionScope) && !isTargetSelectable;
  const deviceScopeUnresolved =
    isWorkspaceAgent && hasDeviceTarget && !isConfirmedDevices && !targetDevice;
  const disabled = isPending || !canEditAgent || scopeBlocked || deviceScopeUnresolved;

  return {
    deviceDefaultCwd,
    disabled,
    hasClearableSelection,
    isLocalDevice,
    selectedDir,
    targetDeviceId,
    usesPersonalSlot,
    visible: true,
  };
};
