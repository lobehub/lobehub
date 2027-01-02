import { timestampMs } from '@bufbuild/protobuf/wkt';
import {
  type DeviceEncryptionKey,
  isQuantumResistant,
  type MasterKeyRecovery,
  type MasterKeyShare,
  type RecoveryKind,
  type SealedRecovery,
  securityCode,
} from '@lobechat/device-key';
import { DeviceKeyService as DeviceKeyRpc } from '@lobechat/proto/api/device_key';
import { TRPCClientError } from '@trpc/client';

import { createGoApiClient } from '@/libs/trpc/goApi/client';

export interface DeviceKeyRegistration extends DeviceEncryptionKey {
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
export interface RegisteredDevice extends DeviceEncryptionKey {
  /** Empty until the device registers with an app that has one. Check it before using it. */
  encryptionKey: string;
  encryptionKeySignature: string;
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

/** A way to get the master key back without a device that has it. */
export interface RecoveryMethod {
  /** In milliseconds. */
  createdAt: number;
  id: string;
  kind: RecoveryKind;
  /** Of a passkey. Empty when it has none. */
  name: string;
}

/** The account's master key, as the server has it. */
export interface AccountMasterKey {
  /** Empty when there is no master key. */
  masterKeyId: string;
  /** The oldest first. */
  recoveryMethods: RecoveryMethod[];
  /** One for each device that has it. Can be empty while there are ways to recover it. */
  shares: MasterKeyShare[];
}

/** `add`: to recover the master key with the passkey later. */
export type PasskeyPurpose = 'add' | 'recover';

export interface PasskeyRequest {
  /** Empty until the page has answered. */
  answer: string;
  encryptionKey: string;
  name: string;
  purpose: PasskeyPurpose;
}

const call = createGoApiClient(DeviceKeyRpc);

const failedWith = (error: unknown, ...codes: string[]) =>
  error instanceof TRPCClientError && codes.includes(error.data?.code);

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
    return keys.map(({ publicKey, registeredAt, ...key }) => ({
      encryptionKey: key.encryptionKey,
      encryptionKeySignature: key.encryptionKeySignature,
      level: key.level,
      name: key.name,
      platform: key.platform,
      publicKey,
      quantumResistant: isQuantumResistant(publicKey),
      registeredAt: registeredAt ? timestampMs(registeredAt) : 0,
      securityCode: securityCode(publicKey),
    }));
  };

  register = async (registration: DeviceKeyRegistration): Promise<void> => {
    await call((client, options) => client.registerDeviceKey(registration, options));
  };

  /** Also succeeds when the key is not registered. Takes the device's share of the master key. */
  remove = async (publicKey: string): Promise<void> => {
    await call((client, options) => client.removeDeviceKey({ publicKey }, options));
  };

  getMasterKey = async (): Promise<AccountMasterKey> => {
    const { masterKeyId, recoveryMethods, shares } = await call((client, options) =>
      client.getMasterKey({}, options),
    );
    return {
      masterKeyId,
      recoveryMethods: recoveryMethods.map(({ createdAt, id, kind, name }) => ({
        createdAt: createdAt ? timestampMs(createdAt) : 0,
        id,
        kind: kind as RecoveryKind,
        name,
      })),
      shares: shares.map((share) => ({
        masterKeyId: share.masterKeyId,
        publicKey: share.publicKey,
        sealed: share.sealed,
        sealedBy: share.sealedBy,
        signature: share.signature,
      })),
    };
  };

  /** Keep a new master key. When another device was faster, that one stays; fetch it again. */
  createMasterKey = async (share: MasterKeyShare): Promise<void> => {
    try {
      await call((client, options) => client.createMasterKey({ share }, options));
    } catch (error) {
      if (!failedWith(error, 'CONFLICT')) throw error;
    }
  };

  shareMasterKey = async (share: MasterKeyShare): Promise<void> => {
    await call((client, options) => client.shareMasterKey({ share }, options));
  };

  /** Delete the master key for every device, with the ways to recover it. */
  removeMasterKey = async (masterKeyId: string): Promise<void> => {
    await call((client, options) => client.removeMasterKey({ masterKeyId }, options));
  };

  /** Replaces what was kept for the same passkey, or the recovery code before. */
  addRecovery = async (recovery: MasterKeyRecovery, name?: string): Promise<void> => {
    await call((client, options) =>
      client.addMasterKeyRecovery({ recovery: { ...recovery, name } }, options),
    );
  };

  /** What was kept, or nothing when `auth` is not of it or there is no such way. */
  openRecovery = async (
    kind: RecoveryKind,
    id: string,
    auth: string,
  ): Promise<SealedRecovery | undefined> => {
    try {
      const { masterKeyId, sealed } = await call((client, options) =>
        client.openMasterKeyRecovery({ auth, id, kind }, options),
      );
      return { id, kind, masterKeyId, sealed };
    } catch (error) {
      if (failedWith(error, 'FORBIDDEN', 'NOT_FOUND')) return undefined;
      throw error;
    }
  };

  /** Also succeeds when there is no such way. */
  removeRecovery = async (kind: RecoveryKind, id: string): Promise<void> => {
    await call((client, options) => client.removeMasterKeyRecovery({ id, kind }, options));
  };

  /** Ask a page in the browser for a passkey. It can be answered for a few minutes. */
  createPasskeyRequest = async (request: {
    encryptionKey: string;
    id: string;
    name: string;
    purpose: PasskeyPurpose;
  }): Promise<void> => {
    await call((client, options) => client.createPasskeyRequest(request, options));
  };

  /** Nothing when it has expired, was replaced, or is of another account. */
  getPasskeyRequest = async (id: string): Promise<PasskeyRequest | undefined> => {
    try {
      const { answer, encryptionKey, name, purpose } = await call((client, options) =>
        client.getPasskeyRequest({ id }, options),
      );
      return { answer, encryptionKey, name, purpose: purpose as PasskeyPurpose };
    } catch (error) {
      if (failedWith(error, 'NOT_FOUND')) return undefined;
      throw error;
    }
  };

  answerPasskeyRequest = async (id: string, answer: string): Promise<void> => {
    await call((client, options) => client.answerPasskeyRequest({ answer, id }, options));
  };

  setTagStyle = async (style: string): Promise<void> => {
    await call((client, options) => client.setQuantumTagStyle({ style }, options));
  };
}

export const deviceKeyService = new DeviceKeyService();
