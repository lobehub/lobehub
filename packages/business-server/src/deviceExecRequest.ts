/**
 * Telling a device's managers that a member asked to run commands on it. The
 * open-source build has no inbox to deliver it to, so a request only shows on
 * the device page and in `lh device grants`; a deployment with one (an
 * approval card in the requesting Agent's conversation with the enroller, an
 * activity entry) overrides this module through its own
 * `@/business/server/...` mapping.
 */

/** A request that was just made, with what an approval card is written from. */
export interface DeviceExecRequestNotice {
  /** The Agent whose run asked, resolved from the signed operation token. */
  agentId?: string;
  /** The Channel the run started in, when it came from a Channel job. */
  channelId?: string;
  /** The command the request is for, cut to a short preview. */
  command: string | null;
  /** `devices.deviceId` of the device asked for. */
  deviceId: string;
  /** The device's friendly name or hostname. */
  deviceName: string | null;
  /** The member who enrolled the device, who is asked first. */
  enrollerUserId: string;
  /** The agent run that asked, when the request came from one. */
  operationId?: string;
  /** The member asking. */
  requesterUserId: string;
  /** `device_exec_grants.id` of the pending row; decided with `device.decideDeviceExec`. */
  requestId: string;
  workspaceId: string;
}

/**
 * Called once per new request, after the response is sent, so it must not be
 * relied on to block anything; a rejection is logged and ignored.
 */
export const notifyDeviceExecRequest = async (
  _notice: DeviceExecRequestNotice,
): Promise<void> => {};

/** A request that was decided, withdrawn, or whose resulting grant was revoked. */
export interface DeviceExecDecisionNotice {
  /** `device_exec_grants.id` of the row that changed. */
  requestId: string;
  workspaceId: string;
}

/**
 * Called after a request is approved or rejected, or an open grant revoked, so
 * whatever showed the request can follow. Runs after the response; must not be
 * relied on to block anything.
 */
export const notifyDeviceExecDecision = async (
  _notice: DeviceExecDecisionNotice,
): Promise<void> => {};
