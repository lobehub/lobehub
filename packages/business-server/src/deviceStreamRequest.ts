/**
 * Telling a computer's owner that a colleague asks to watch or control its screen, and telling the
 * colleague what came of it. The open-source build delivers neither: a request shows where
 * `device.listDeviceStreamGrants` is read. A deployment with an inbox overrides this module
 * through its own `@/business/server/...` mapping.
 */

/** A request that was just made, with what an approval card is written from. */
export interface DeviceStreamRequestNotice {
  access: 'control' | 'view';
  /** The Agent whose run the request is for, or else the one it was made through. */
  agentId?: string;
  deviceId: string;
  /** The device's friendly name or hostname. */
  deviceName: string | null;
  operationId?: string;
  /** The person whose computer it is, the only one who may answer. */
  ownerUserId: string;
  reason: string | null;
  requesterUserId: string;
  /** Decided with `device.decideDeviceStream`. */
  requestId: string;
  workspaceId: string;
}

/** Called once per new request, after the response is sent; a rejection is logged and ignored. */
export const notifyDeviceStreamRequest = async (
  _notice: DeviceStreamRequestNotice,
): Promise<void> => {};

/** A request that was answered or withdrawn, or a grant that was taken back. */
export interface DeviceStreamDecisionNotice {
  requestId: string;
  workspaceId: string;
}

export const notifyDeviceStreamDecision = async (
  _notice: DeviceStreamDecisionNotice,
): Promise<void> => {};
