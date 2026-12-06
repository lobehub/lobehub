import type { ChatMessageError, DevicePoolUnavailableErrorData } from '@lobechat/types';
import { ChatErrorType } from '@lobechat/types';

const REASONS = new Set<DevicePoolUnavailableErrorData['reason']>([
  'all-paused',
  'device-not-in-pool',
  'empty',
  'error',
  'no-login',
  'not-found',
  'offline',
]);

/**
 * The run error of an agent whose device pool had no device for the run. An
 * older error without its structured body (or with a reason this client does
 * not know) falls back to the generic card.
 */
export const readDevicePoolUnavailable = (
  error: ChatMessageError | null | undefined,
): DevicePoolUnavailableErrorData | undefined => {
  if (error?.type !== ChatErrorType.DevicePoolUnavailable) return;
  const body = error.body as Partial<DevicePoolUnavailableErrorData> | undefined;
  if (body?.code !== 'DEVICE_POOL_UNAVAILABLE' || !body.reason || !REASONS.has(body.reason)) return;
  return {
    code: body.code,
    poolId: typeof body.poolId === 'string' ? body.poolId : '',
    reason: body.reason,
  };
};
