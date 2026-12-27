import type { ClaudeCodeQuotaSnapshot } from '@lobechat/heterogeneous-agents/quota';

import type { ManagedDeviceScope } from './managedDevice';

/**
 * Claude Code quota a deployment answers for a device itself. The open-source
 * build answers none, so the device samples its own login; a deployment whose
 * devices run on a server-held credential (no login on the device to sample)
 * overrides this module through its own `@/business/server/...` mapping.
 */

/** A device whose Claude Code quota a user asks for. */
export interface DeviceClaudeCodeQuotaRequest extends ManagedDeviceScope {
  /** `devices.deviceId` the quota is asked for. */
  deviceId: string;
  force?: boolean;
}

/**
 * The quota the deployment reports for this device, or `undefined` to let the
 * device sample its own login.
 */
export const resolveDeviceClaudeCodeQuota = async (
  _request: DeviceClaudeCodeQuotaRequest,
): Promise<ClaudeCodeQuotaSnapshot | undefined> => undefined;
