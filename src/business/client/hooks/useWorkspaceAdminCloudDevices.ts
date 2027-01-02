import type { DeviceListItem, DeviceScope, ManagedDevicePhase } from '@lobechat/types';

export interface WorkspaceAdminCloudDeviceGovernance {
  /** Whether force-suspend is currently actionable (e.g., running or waking). */
  canSuspend: boolean;
  /** Formatted current-cycle runtime & billed usage shown in the card footer. */
  cycleUsageLabel?: string;
  /** Detailed tooltip for the cycle usage readout and admin governance boundary. */
  cycleUsageTooltip?: string;
  /**
   * True for another member's private workspace cloud device: the card is shown
   * in the unified cloud device list for quota/usage visibility and limited
   * governance (suspend/reclaim), without allowing detail/data-plane navigation.
   */
  governanceOnly: boolean;
  /** Localized badge shown on another member's private cloud card (e.g. `Member private · Bob`). */
  memberPrivateBadge?: string;
  /** Permanently reclaim & delete this workspace cloud device (opens confirmation). */
  onReclaim: () => void;
  /** Force-suspend this workspace cloud device (opens confirmation). */
  onSuspend: () => void;
  /** Authoritative provider phase (used for governance-only cards which carry no gateway channels). */
  phase: ManagedDevicePhase | null;
  /** Tooltip explaining privacy & admin governance boundaries on the private lock icon. */
  privateLockTooltip?: string;
  /** Localized menu label for permanent reclaim/delete. */
  reclaimLabel: string;
  /** Localized menu label for force suspend. */
  suspendLabel: string;
}

export interface WorkspaceAdminCloudDevicesResult {
  /**
   * Other members' private workspace cloud devices visible to workspace admins
   * strictly for quota/usage visibility and limited governance (never in `listDevices`).
   */
  extraDevices: DeviceListItem[];
  /** Per-device governance metadata & actions keyed by `deviceId`. */
  governanceByDeviceId: ReadonlyMap<string, WorkspaceAdminCloudDeviceGovernance>;
  /** Revalidate the admin cloud device list. */
  refresh: () => Promise<void>;
}

const EMPTY_GOVERNANCE_MAP: ReadonlyMap<string, WorkspaceAdminCloudDeviceGovernance> = new Map();
const EMPTY_DEVICES: DeviceListItem[] = [];
const NOOP_REFRESH = async () => {};

/**
 * Workspace admin view of all managed cloud devices (including other members'
 * private cloud devices) for the unified Cloud Devices list.
 * Open-source builds have no managed cloud devices, so this returns empty state.
 */
export const useWorkspaceAdminCloudDevices = (
  _scope: DeviceScope,
  _existingDevices: DeviceListItem[],
): WorkspaceAdminCloudDevicesResult => ({
  extraDevices: EMPTY_DEVICES,
  governanceByDeviceId: EMPTY_GOVERNANCE_MAP,
  refresh: NOOP_REFRESH,
});

/** Revalidate cached workspace admin cloud devices (no-op in OSS). */
export const refreshWorkspaceAdminCloudDevices = async (): Promise<void> => {};
