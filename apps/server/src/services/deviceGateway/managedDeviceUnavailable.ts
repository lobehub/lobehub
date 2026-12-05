import { ChatErrorType, type ErrorType } from '@lobechat/types';
import debug from 'debug';

import { managedDeviceProvider } from '@/business/server/managedDevice';

const log = debug('lobe-server:managed-device-unavailable');

const BY_REASON = {
  ended: {
    errorType: ChatErrorType.ManagedDeviceEnded,
    message: "This agent's cloud device was deleted because its service period ended.",
  },
  frozen: {
    errorType: ChatErrorType.ManagedDeviceFrozen,
    message: "This agent's cloud device is paused because its service period ended.",
  },
} as const;

/**
 * The dedicated error a failed dispatch should show when the missing device was
 * a managed device whose service ended; `undefined` keeps the generic answer.
 * Never throws: a failed lookup must not mask the original dispatch error.
 */
export const describeUnavailableManagedDevice = async (
  scope: { userId: string; workspaceId?: string },
  deviceId: string,
): Promise<{ errorType: ErrorType; message: string } | undefined> => {
  try {
    const reason = await managedDeviceProvider.describeUnavailable?.(scope, deviceId);
    return reason ? BY_REASON[reason] : undefined;
  } catch (error) {
    log(
      'describeUnavailable failed for %s: %s',
      deviceId,
      error instanceof Error ? error.message : error,
    );
    return undefined;
  }
};
