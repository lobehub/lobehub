import { randomBytes } from 'node:crypto';

import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { DeviceKeyError } from './driver';
import { encoder, frame } from './frame';
import {
  type DeviceEncryptionKey,
  fromBase64Url,
  isEncryptionKeyOf,
  MASTER_KEY_SHARE_CONTEXT,
  type MasterKeyShare,
  masterKeySharePayload,
  toBase64Url,
  verifySignature,
} from './protocol';
import {
  hashOfAuth,
  MASTER_KEY_RECOVERY_CONTEXT,
  type MasterKeyRecovery,
  masterKeyRecoveryPayload,
  type RecoverySecret,
  type SealedRecovery,
} from './recovery';
import { seal, sealWithSecret, unsealWithSecret } from './seal';
import type { DeviceKeyStore } from './store';

const MASTER_KEY_LENGTH = 32;
const DERIVE_LABEL = 'lobehub/master-key/derive/v1';

/**
 * A key for one purpose. The master key itself never encrypts anything but is only derived from, so
 * that what one kind of credential is encrypted with says nothing about another.
 */
export const deriveFromMasterKey = (
  masterKey: Uint8Array,
  purpose: string,
  length = 32,
): Uint8Array =>
  hkdf(
    sha256,
    masterKey,
    undefined,
    frame(encoder.encode(DERIVE_LABEL), encoder.encode(purpose)),
    length,
  );

const idOf = (masterKey: Uint8Array) => toBase64Url(deriveFromMasterKey(masterKey, 'id', 16));

/** Binds the ciphertext to the account, the master key and the device. */
const sealInfo = (userId: string, masterKeyId: string, publicKey: string) =>
  frame(...['master-key', userId, masterKeyId, publicKey].map((part) => encoder.encode(part)));

const recoveryInfo = (userId: string, { id, kind, masterKeyId }: Omit<SealedRecovery, 'sealed'>) =>
  frame(
    ...['master-key-recovery', userId, masterKeyId, kind, id].map((part) => encoder.encode(part)),
  );

/** The recovery code or the passkey is not the one that the master key was kept for. */
export class RecoveryMismatchError extends Error {
  constructor() {
    super('The secret does not open the master key');
    this.name = 'RecoveryMismatchError';
  }
}

/**
 * The account's master key, as this computer deals with it. The key is made here, is only in memory
 * while it is used, and leaves only encrypted for one device.
 */
export class MasterKeyVault {
  constructor(private readonly store: DeviceKeyStore) {}

  /** Make a new master key, and the share of it for this computer. */
  async create(userId: string): Promise<MasterKeyShare> {
    const { encryptionKey, publicKey } = await this.store.encryptionKey();
    const masterKey = new Uint8Array(randomBytes(MASTER_KEY_LENGTH));
    try {
      const share = await this.seal(userId, masterKey, publicKey, encryptionKey);
      // A share that does not open must not become the only one there is.
      (await this.open(userId, share)).fill(0);
      return share;
    } finally {
      masterKey.fill(0);
    }
  }

  /** The master key. Overwrite it after use. */
  async open(userId: string, share: MasterKeyShare): Promise<Uint8Array> {
    const { masterKeyId, publicKey, sealed, sealedBy, signature } = share;
    const payload = masterKeySharePayload(userId, share);
    if (
      !verifySignature({
        context: MASTER_KEY_SHARE_CONTEXT,
        payload,
        publicKey: sealedBy,
        signature,
      })
    )
      throw new DeviceKeyError('FAILED', 'The share is not signed by the device that made it');
    const masterKey = await this.store.unseal(
      publicKey,
      sealInfo(userId, masterKeyId, publicKey),
      fromBase64Url(sealed),
    );
    if (masterKey.length === MASTER_KEY_LENGTH && idOf(masterKey) === masterKeyId) return masterKey;
    masterKey.fill(0);
    throw new DeviceKeyError('FAILED', 'The share holds another master key');
  }

  /**
   * Make the share for another device. `device.publicKey` has to be the one whose security code the
   * person compared: the server says which devices there are, and could make one up.
   */
  async share(
    userId: string,
    own: MasterKeyShare,
    device: DeviceEncryptionKey & { publicKey: string },
  ): Promise<MasterKeyShare> {
    if (!isEncryptionKeyOf(device.publicKey, device))
      throw new DeviceKeyError('FAILED', 'The encryption key is not of this device');
    const masterKey = await this.open(userId, own);
    try {
      return await this.seal(userId, masterKey, device.publicKey, device.encryptionKey);
    } finally {
      masterKey.fill(0);
    }
  }

  /** Keep the master key for a way to recover it, which then needs no device. */
  async keepForRecovery(
    userId: string,
    own: MasterKeyShare,
    { id, kind }: Pick<SealedRecovery, 'id' | 'kind'>,
    { auth, secret }: RecoverySecret,
  ): Promise<MasterKeyRecovery> {
    const { masterKeyId } = own;
    const way = { id, kind, masterKeyId };
    const masterKey = await this.open(userId, own);
    try {
      const sealed = toBase64Url(
        await sealWithSecret(secret, recoveryInfo(userId, way), masterKey),
      );
      const recovery = { ...way, authHash: hashOfAuth(auth), sealed };
      const { publicKey: sealedBy, signature } = await this.store.signAs(
        MASTER_KEY_RECOVERY_CONTEXT,
        masterKeyRecoveryPayload(userId, recovery),
      );
      return { ...recovery, sealedBy, signature };
    } finally {
      masterKey.fill(0);
    }
  }

  /**
   * Get the master key back, and make the share of it for this computer. What opens with the secret
   * was made by somebody who had it, so this does not rely on the server.
   */
  async recover(
    userId: string,
    recovery: SealedRecovery,
    { secret }: Pick<RecoverySecret, 'secret'>,
  ): Promise<MasterKeyShare> {
    const { encryptionKey, publicKey } = await this.store.encryptionKey();
    let masterKey: Uint8Array;
    try {
      masterKey = await unsealWithSecret(
        secret,
        recoveryInfo(userId, recovery),
        fromBase64Url(recovery.sealed),
      );
    } catch {
      throw new RecoveryMismatchError();
    }
    try {
      if (masterKey.length !== MASTER_KEY_LENGTH || idOf(masterKey) !== recovery.masterKeyId)
        throw new RecoveryMismatchError();
      const share = await this.seal(userId, masterKey, publicKey, encryptionKey);
      (await this.open(userId, share)).fill(0);
      return share;
    } finally {
      masterKey.fill(0);
    }
  }

  private async seal(
    userId: string,
    masterKey: Uint8Array,
    publicKey: string,
    encryptionKey: string,
  ): Promise<MasterKeyShare> {
    const masterKeyId = idOf(masterKey);
    const sealed = toBase64Url(
      await seal(fromBase64Url(encryptionKey), sealInfo(userId, masterKeyId, publicKey), masterKey),
    );
    const share = { masterKeyId, publicKey, sealed };
    const { publicKey: sealedBy, signature } = await this.store.signAs(
      MASTER_KEY_SHARE_CONTEXT,
      masterKeySharePayload(userId, share),
    );
    return { ...share, sealedBy, signature };
  }
}
