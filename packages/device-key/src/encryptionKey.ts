import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { link, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

import {
  createAgreementDriver,
  DeviceKeyError,
  type DriverOptions,
  toDeviceKeyError,
} from './driver';
import { encoder } from './frame';
import { ENCRYPTION_KEY_LENGTH, fromBase64Url, toBase64Url } from './protocol';
import { seal, sealLocally, unseal, unsealLocally } from './seal';
import type { AgreementBackend, DeviceKeyBackend } from './types';

/**
 * What the shared file says about this computer's encryption key. Like the record of the device's
 * key, except that it holds the ML-KEM half where no chip does, locked with the P-256 half.
 */
interface EncryptionKeyRecord {
  backend: AgreementBackend;
  /** The device's key that vouches for this one. */
  deviceKey: string;
  keyId: string;
  mlKem: { keyId: string } | { sealedSeed: string };
  /** See `ENCRYPTION_KEY_LENGTH`. */
  publicKey: string;
  version: 1;
}

const POINT_LENGTH = 65;
const SEED_LENGTH = 64;
const SEED_LABEL = 'lobehub/device-key/ml-kem-seed/v1';
const SELF_CHECK = encoder.encode('self-check');
const ML_KEM = 'secure-enclave-ml-kem';
const UUID = /^[\da-f-]{36}$/;

/** Kept where the device's own key is, so it is kept just as well. */
const AGREEMENT_BACKENDS: Record<DeviceKeyBackend, AgreementBackend> = {
  'cng': 'cng',
  'file': 'file',
  'keychain': 'keychain',
  'keyring': 'keyring',
  'secure-enclave': 'secure-enclave',
  'secure-enclave-ml-dsa': 'secure-enclave',
  'tpm': 'tpm',
};

const isRecord = (value: any): value is EncryptionKeyRecord =>
  value?.version === 1 &&
  Object.values(AGREEMENT_BACKENDS).includes(value.backend) &&
  UUID.test(value.keyId) &&
  (UUID.test(value.mlKem?.keyId) || typeof value.mlKem?.sealedSeed === 'string') &&
  fromBase64Url(value.publicKey).length === ENCRYPTION_KEY_LENGTH;

/**
 * The key that others encrypt to for this computer. It belongs to the device's key, and comes and
 * goes with it. `DeviceKeyStore` keeps these calls in order and is the only one to make them.
 */
export class EncryptionKeyStore {
  constructor(private readonly options: DriverOptions) {}

  /** The key that belongs to `deviceKey`, made now if there is none. */
  async ensure(deviceKey: string, kept: DeviceKeyBackend): Promise<string> {
    const existing = await this.read(deviceKey);
    if (existing) return existing.publicKey;
    await this.clearDamaged(deviceKey);

    const record = await this.create(deviceKey, AGREEMENT_BACKENDS[kept]);
    if (await this.save(record)) return record.publicKey;
    await this.discard(record);
    // The other app was faster.
    const winner = await this.read(deviceKey);
    if (!winner) throw new DeviceKeyError('FAILED', 'The encryption key was removed meanwhile');
    return winner.publicKey;
  }

  /** Decrypt what was sealed for the key that belongs to `deviceKey`. */
  async unseal(deviceKey: string, info: Uint8Array, sealed: Uint8Array): Promise<Uint8Array> {
    const record = await this.read(deviceKey);
    if (!record) throw new DeviceKeyError('NOT_FOUND', 'This device has no encryption key');
    return this.unsealWith(record, info, sealed);
  }

  /** Delete the key that belongs to `deviceKey`. A failure leaves a key that nothing refers to. */
  async remove(deviceKey: string) {
    const record = await this.read(deviceKey);
    await rm(this.recordPath(deviceKey), { force: true });
    await this.discard(record);
  }

  /** Named after the device's key, so that what another key left behind is never in the way. */
  private recordPath(deviceKey: string) {
    const name = createHash('sha256').update(deviceKey).digest('hex').slice(0, 16);
    return path.join(this.options.directory, `encryption-${name}.json`);
  }

  private driver(backend: AgreementBackend) {
    return createAgreementDriver(backend, this.options);
  }

  /**
   * Nothing can use a damaged record any more, but by now the other app may have put a good one
   * there. So look at what was really taken away, and put a good one back.
   */
  private async clearDamaged(deviceKey: string) {
    const file = this.recordPath(deviceKey);
    const taken = `${file}.${randomUUID()}`;
    try {
      await rename(file, taken);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    try {
      if (await this.read(deviceKey, taken)) await link(taken, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      await rm(taken, { force: true });
    }
  }

  private async read(
    deviceKey: string,
    file = this.recordPath(deviceKey),
  ): Promise<EncryptionKeyRecord | null> {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    try {
      const record = JSON.parse(text);
      return isRecord(record) && record.deviceKey === deviceKey ? record : null;
    } catch {
      return null;
    }
  }

  private async create(deviceKey: string, backend: AgreementBackend): Promise<EncryptionKeyRecord> {
    const keyId = randomUUID();
    let record: EncryptionKeyRecord | undefined;
    try {
      const point = await this.driver(backend).create(keyId);
      const { mlKem, publicKey } = await this.createMLKem(backend, point);
      record = {
        backend,
        deviceKey,
        keyId,
        mlKem,
        publicKey: toBase64Url(new Uint8Array(Buffer.concat([point, publicKey]))),
        version: 1,
      };
      // Some chips make a key and then fail to use it.
      const text = randomBytes(32);
      const sealed = await seal(fromBase64Url(record.publicKey), SELF_CHECK, text);
      if (!text.equals(await this.unsealWith(record, SELF_CHECK, sealed)))
        throw new DeviceKeyError('FAILED', 'The encryption key does not work');
      return record;
    } catch (error) {
      if (record) await this.discard(record);
      else await this.discardKey(backend, keyId);
      throw toDeviceKeyError(error);
    }
  }

  private async createMLKem(backend: AgreementBackend, point: Uint8Array) {
    if (backend === 'secure-enclave') {
      const keyId = randomUUID();
      try {
        return { mlKem: { keyId }, publicKey: await this.driver(ML_KEM).create(keyId) };
      } catch (error) {
        await this.discardKey(ML_KEM, keyId);
        // Before macOS 26, or a chip without it.
        if (toDeviceKeyError(error).code === 'LOCKED') throw error;
      }
    }
    const seed = new Uint8Array(randomBytes(SEED_LENGTH));
    const { publicKey, secretKey } = ml_kem768.keygen(seed);
    const sealedSeed = toBase64Url(await sealLocally(point, SEED_LABEL, seed));
    seed.fill(0);
    secretKey.fill(0);
    return { mlKem: { sealedSeed }, publicKey };
  }

  private async unsealWith(record: EncryptionKeyRecord, info: Uint8Array, sealed: Uint8Array) {
    const encryptionKey = fromBase64Url(record.publicKey);
    const agree = (point: Uint8Array) => this.driver(record.backend).agree(record.keyId, point);
    try {
      return await unseal(
        {
          agree,
          decapsulate: (ciphertext) => this.decapsulate(record, encryptionKey, agree, ciphertext),
          encryptionKey,
        },
        info,
        sealed,
      );
    } catch (error) {
      throw toDeviceKeyError(error);
    }
  }

  private async decapsulate(
    { mlKem }: EncryptionKeyRecord,
    encryptionKey: Uint8Array,
    agree: (point: Uint8Array) => Promise<Uint8Array>,
    ciphertext: Uint8Array,
  ) {
    if ('keyId' in mlKem) return this.driver(ML_KEM).agree(mlKem.keyId, ciphertext);
    const point = encryptionKey.subarray(0, POINT_LENGTH);
    const seed = await unsealLocally(agree, point, SEED_LABEL, fromBase64Url(mlKem.sealedSeed));
    const { secretKey } = ml_kem768.keygen(seed);
    try {
      return ml_kem768.decapsulate(ciphertext, secretKey);
    } finally {
      seed.fill(0);
      secretKey.fill(0);
    }
  }

  /** False when the other app has put its record there first. */
  private async save(record: EncryptionKeyRecord): Promise<boolean> {
    const file = this.recordPath(record.deviceKey);
    const temporary = `${file}.${record.keyId}`;
    try {
      await writeFile(temporary, JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 });
      await link(temporary, file);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      await this.discard(record);
      throw error;
    } finally {
      await rm(temporary, { force: true });
    }
  }

  private async discard(record: EncryptionKeyRecord | null) {
    if (!record) return;
    await this.discardKey(record.backend, record.keyId);
    if ('keyId' in record.mlKem) await this.discardKey(ML_KEM, record.mlKem.keyId);
  }

  private async discardKey(backend: AgreementBackend, keyId: string) {
    await this.driver(backend)
      .remove(keyId)
      .catch(() => {});
  }
}
