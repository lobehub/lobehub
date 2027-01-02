import os from 'node:os';

import type { DeviceIdentity } from '@lobechat/device-identity';

import { getDesktopDeviceMetadata } from '@/utils/deviceMetadata';

import type { DeviceRegistrar } from './gatewayConnectionHandlers';

/** Whether the signed-in server offers remote view; StreamingCtr owns the answer. */
let streamingOffered: () => boolean = () => true;
export const setStreamingOffered = (check: () => boolean) => {
  streamingOffered = check;
};

/**
 * Register this machine with the server registry before its personal
 * connection opens, so the device row exists by the time the gateway reports
 * it online. Best-effort, except for a full plan: that refusal is returned,
 * since the server will not take this machine and it must not serve runs.
 * Any other failure is only logged.
 */
export const registerBeforeConnect = async (
  registrar: DeviceRegistrar | null,
  identity: DeviceIdentity,
  auth: { serverUrl: string; token: string },
  logger: { warn: (message: string) => void },
): Promise<Error | undefined> => {
  try {
    await registrar?.(
      {
        architecture: os.arch(),
        deviceId: identity.deviceId,
        hostname: os.hostname(),
        identitySource: identity.identitySource,
        metadata: getDesktopDeviceMetadata({ streaming: streamingOffered() }),
        platform: process.platform,
      },
      auth,
    );
  } catch (error) {
    if ((error as Error)?.name === 'OwnDeviceLimitReachedError') return error as Error;
    logger.warn(`Device registration failed (non-fatal): ${(error as Error)?.message}`);
  }
  return undefined;
};
