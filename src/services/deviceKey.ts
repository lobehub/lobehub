import { timestampMs } from '@bufbuild/protobuf/wkt';
import { isQuantumResistant, securityCode } from '@lobechat/device-key';
import { DeviceKeyService as DeviceKeyRpc } from '@lobechat/proto/api/device_key';

import { createGoApiClient } from '@/libs/trpc/goApi/client';

export interface DeviceKeyRegistration {
  challenge: string;
  degradedReason?: string;
  /** The one the device has in the person's own list of devices. */
  deviceId?: string;
  level: string;
  name: string;
  platform: string;
  publicKey: string;
  signature: string;
}

/** A device whose key is registered with the account. */
export interface RegisteredDevice {
  /** What the device said about itself, like the name and the platform; nobody can check it. */
  level: string;
  name: string;
  platform: string;
  publicKey: string;
  /** Read from the public key, unlike the level. */
  quantumResistant: boolean;
  /** In milliseconds. */
  registeredAt: number;
  /** Made here from the public key, so it is the one the device itself shows. */
  securityCode: string;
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

  /** How the user wants the tag of a quantum-resistant key to look. Empty before a choice. */
  getTagStyle = async (): Promise<string> => {
    const { style } = await call((client, options) => client.getQuantumTagStyle({}, options));
    return style;
  };

  /** Every registered device of the account, the oldest first. */
  list = async (): Promise<RegisteredDevice[]> => {
    const { keys } = await call((client, options) => client.listDeviceKeys({}, options));
    return keys.map(({ level, name, platform, publicKey, registeredAt }) => ({
      level,
      name,
      platform,
      publicKey,
      quantumResistant: isQuantumResistant(publicKey),
      registeredAt: registeredAt ? timestampMs(registeredAt) : 0,
      securityCode: securityCode(publicKey),
    }));
  };

  register = async (registration: DeviceKeyRegistration): Promise<void> => {
    await call((client, options) => client.registerDeviceKey(registration, options));
  };

  /** Also succeeds when the key is not registered. */
  remove = async (publicKey: string): Promise<void> => {
    await call((client, options) => client.removeDeviceKey({ publicKey }, options));
  };

  setTagStyle = async (style: string): Promise<void> => {
    await call((client, options) => client.setQuantumTagStyle({ style }, options));
  };
}

export const deviceKeyService = new DeviceKeyService();
