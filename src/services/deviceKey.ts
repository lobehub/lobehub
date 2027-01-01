import { DeviceKeyService as DeviceKeyRpc } from '@lobechat/proto/api/device_key';

import { createGoApiClient } from '@/libs/trpc/goApi/client';

export interface DeviceKeyRegistration {
  challenge: string;
  degradedReason?: string;
  level: string;
  name: string;
  platform: string;
  publicKey: string;
  signature: string;
}

const call = createGoApiClient(DeviceKeyRpc);

/**
 * The device keys registered with the account. Only the API service in Go has them. They are to
 * move to a service of their own later, and this is the one place in the app that calls it.
 */
class DeviceKeyService {
  /** What the device has to sign; good for one registration within a few minutes. */
  createChallenge = async (): Promise<string> => {
    const { challenge } = await call((client, options) =>
      client.createDeviceKeyChallenge({}, options),
    );
    return challenge;
  };

  isRegistered = async (publicKey: string): Promise<boolean> => {
    const { keys } = await call((client, options) => client.listDeviceKeys({}, options));
    return keys.some((key) => key.publicKey === publicKey);
  };

  register = async (registration: DeviceKeyRegistration): Promise<void> => {
    await call((client, options) => client.registerDeviceKey(registration, options));
  };

  /** Also succeeds when the key is not registered. */
  remove = async (publicKey: string): Promise<void> => {
    await call((client, options) => client.removeDeviceKey({ publicKey }, options));
  };
}

export const deviceKeyService = new DeviceKeyService();
