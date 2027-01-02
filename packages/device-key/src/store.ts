import { randomBytes, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  createDriver,
  DeviceKeyError,
  type DeviceKeyErrorCode,
  type NativeDeviceKey,
  toDeviceKeyError,
} from './driver';
import { EncryptionKeyStore } from './encryptionKey';
import {
  type DeviceEncryptionKey,
  encodePublicKey,
  ENCRYPTION_KEY_CONTEXT,
  fromBase64Url,
  keyAlgorithm,
  securityCode,
  signatureDigest,
  toBase64Url,
  verifySignature,
} from './protocol';
import type {
  DeviceKeyBackend,
  DeviceKeyDegradedReason,
  DeviceKeyLevel,
  DeviceKeyProblem,
  DeviceKeyStatus,
} from './types';

/** What the shared file says about this computer's key. The private part is never in it. */
interface DeviceKeyRecord {
  backend: DeviceKeyBackend;
  createdAt: number;
  degradedReason?: DeviceKeyDegradedReason;
  keyId: string;
  publicKey: string;
  version: 1;
}

const LEVELS: Record<DeviceKeyBackend, DeviceKeyLevel> = {
  'cng': 'system',
  'file': 'file',
  'keychain': 'system',
  'keyring': 'system',
  'secure-enclave': 'hardware',
  'secure-enclave-ml-dsa': 'hardware',
  'tpm': 'hardware',
};

/** Best first. Windows has no `file`: its software key store is part of the system. */
const BACKENDS: Partial<Record<NodeJS.Platform, DeviceKeyBackend[]>> = {
  darwin: ['secure-enclave-ml-dsa', 'secure-enclave', 'keychain', 'file'],
  linux: ['keyring', 'file'],
  win32: ['tpm', 'cng'],
};

const SELF_CHECK = 'self-check';

/**
 * Why to try the next store after `backend` failed while enrolling, or null to stop there.
 * A locked store, or a software store that failed, stops: the person can fix it and try again,
 * while a lower level would stay for good.
 */
const nextReason = (
  backend: DeviceKeyBackend,
  code: DeviceKeyErrorCode,
): DeviceKeyDegradedReason | null => {
  if (code === 'LOCKED') return null;
  if (backend === 'keyring') return code === 'UNSUPPORTED' ? 'no-keyring' : null;
  if (code === 'NOT_ENTITLED') return 'app-not-signed';
  return backend === 'secure-enclave' || backend === 'tpm' ? 'hardware-unavailable' : null;
};

const problemOf = (code: DeviceKeyErrorCode, backend: DeviceKeyBackend): DeviceKeyProblem => {
  if (code === 'NOT_FOUND') return 'key-missing';
  if (code === 'NOT_ENTITLED') return 'app-unsupported';
  // A keyring that does not answer is down, not out of this app's reach.
  if (code === 'UNSUPPORTED' && backend !== 'keyring') return 'app-unsupported';
  return 'key-error';
};

const parseRecord = (text: string): DeviceKeyRecord | null => {
  try {
    const record = JSON.parse(text) as DeviceKeyRecord;
    // `keyId` ends up in a file name.
    if (
      record.version !== 1 ||
      !Object.hasOwn(LEVELS, record.backend) ||
      !/^[\da-f-]{36}$/.test(record.keyId) ||
      typeof record.createdAt !== 'number'
    )
      return null;
    securityCode(record.publicKey);
    return record;
  } catch {
    return null;
  }
};

const recordId = (record: 'invalid' | DeviceKeyRecord | null) =>
  typeof record === 'object' ? record?.keyId : record;

const publicKeyOf = (record: 'invalid' | DeviceKeyRecord) =>
  record === 'invalid' ? undefined : record.publicKey;

export interface DeviceKeyStoreOptions {
  /** Shared by every app that uses this computer's key. */
  directory: string;
  /** Null when this build has no addon for the platform. */
  native: NativeDeviceKey | null;
  platform?: NodeJS.Platform;
}

/**
 * This computer's one device key. LobeHub and Lobot use the same directory and the same stores,
 * so joining in either app counts for both: the record is created only if there is none, and the
 * app that loses the race drops its key and takes the winner's.
 */
export class DeviceKeyStore {
  private queue: Promise<unknown> = Promise.resolve();

  private readonly encryption: EncryptionKeyStore;

  constructor(private readonly options: DeviceKeyStoreOptions) {
    this.encryption = new EncryptionKeyStore(options);
  }

  /** Check the key by signing with it, so what this says is true now. */
  status(): Promise<DeviceKeyStatus> {
    return this.exclusive(() => this.check());
  }

  /** Which store holds the key, without touching it. Null when not enrolled. */
  async backend(): Promise<DeviceKeyBackend | null> {
    const record = await this.read();
    return record && record !== 'invalid' ? record.backend : null;
  }

  /** Make this computer's key in the best store that really works here; keeps an existing one. */
  enroll(): Promise<DeviceKeyStatus> {
    return this.exclusive(async () => {
      if (!(await this.read())) await this.save(await this.create());
      return this.check();
    });
  }

  /**
   * Delete the key and the record, for every app on this computer. `publicKey` is the one the person
   * removes, as `status` gave it (none when the record is invalid). If the other app has replaced
   * that key since, the new one stays.
   * `keyDeleted` is false when the store could not delete it; nothing refers to that key any more.
   */
  remove(publicKey: string | undefined): Promise<{ keyDeleted: boolean }> {
    return this.exclusive(async () => {
      const record = await this.read();
      if (record && publicKeyOf(record) !== publicKey) return { keyDeleted: true };
      let keyDeleted = true;
      if (record && record !== 'invalid') {
        try {
          await this.driver(record.backend).remove(record.keyId);
        } catch (cause) {
          const error = toDeviceKeyError(cause);
          // Another app or an unlocked store can still delete it properly.
          if (
            error.code === 'LOCKED' ||
            problemOf(error.code, record.backend) === 'app-unsupported'
          )
            throw error;
          keyDeleted = error.code === 'NOT_FOUND';
        }
      }
      // Deleting the key can take a while. If the other app removed this device and enrolled it
      // again in that time, the file is now about the new key and has to stay.
      const current = await this.read();
      if (recordId(current) === recordId(record)) await rm(this.recordPath, { force: true });
      if (publicKey) await this.encryption.remove(publicKey);
      return { keyDeleted };
    });
  }

  /** Sign for one purpose (`context`); throws rather than return a signature that does not verify. */
  async sign(context: string, payload: Uint8Array): Promise<string> {
    return (await this.signAs(context, payload)).signature;
  }

  /** `sign`, and the key that did: the other app may have replaced the one known before. */
  signAs(context: string, payload: Uint8Array): Promise<{ publicKey: string; signature: string }> {
    return this.exclusive(async () => {
      const record = await this.enrolled();
      return {
        publicKey: record.publicKey,
        signature: await this.signWith(record, context, payload),
      };
    });
  }

  /** The key that others encrypt to for this computer, made on first use, with its proof. */
  encryptionKey(): Promise<DeviceEncryptionKey & { publicKey: string }> {
    return this.exclusive(async () => {
      const record = await this.enrolled();
      const { backend, publicKey } = record;
      const encryptionKey = await this.encryption.ensure(publicKey, backend);
      const payload = fromBase64Url(encryptionKey);
      return {
        encryptionKey,
        encryptionKeySignature: await this.signWith(record, ENCRYPTION_KEY_CONTEXT, payload),
        publicKey,
      };
    });
  }

  /** Decrypt what was sealed for the computer with this key. */
  unseal(publicKey: string, info: Uint8Array, sealed: Uint8Array): Promise<Uint8Array> {
    return this.exclusive(() => this.encryption.unseal(publicKey, info, sealed));
  }

  private get recordPath() {
    return path.join(this.options.directory, 'identity.json');
  }

  private driver(backend: DeviceKeyBackend) {
    return createDriver(backend, this.options);
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => {});
    return run;
  }

  private async read(): Promise<'invalid' | DeviceKeyRecord | null> {
    try {
      return parseRecord(await readFile(this.recordPath, 'utf8')) ?? 'invalid';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  private async enrolled(): Promise<DeviceKeyRecord> {
    const record = await this.read();
    if (!record || record === 'invalid')
      throw new DeviceKeyError('NOT_FOUND', 'This device is not enrolled');
    return record;
  }

  private async signWith(
    record: Pick<DeviceKeyRecord, 'backend' | 'keyId' | 'publicKey'>,
    context: string,
    payload: Uint8Array,
  ): Promise<string> {
    let signature: string;
    try {
      signature = toBase64Url(
        await this.driver(record.backend).sign(
          record.keyId,
          signatureDigest(keyAlgorithm(record.publicKey), context, payload),
        ),
      );
    } catch (error) {
      throw toDeviceKeyError(error);
    }
    if (!verifySignature({ context, payload, publicKey: record.publicKey, signature }))
      throw new DeviceKeyError('NOT_FOUND', 'The stored key is not the one this device enrolled');
    return signature;
  }

  private async check(): Promise<DeviceKeyStatus> {
    const record = await this.read();
    if (!record) return { state: 'not-enrolled' };
    if (record === 'invalid') return { problem: 'record-invalid', state: 'unavailable' };
    const code = securityCode(record.publicKey);
    try {
      await this.signWith(record, SELF_CHECK, randomBytes(32));
    } catch (error) {
      return {
        problem: problemOf(toDeviceKeyError(error).code, record.backend),
        publicKey: record.publicKey,
        securityCode: code,
        state: 'unavailable',
      };
    }
    return {
      degradedReason: record.degradedReason,
      enrolledAt: record.createdAt,
      level: LEVELS[record.backend],
      publicKey: record.publicKey,
      securityCode: code,
      state: 'enrolled',
    };
  }

  private async create(): Promise<DeviceKeyRecord> {
    const { native, platform = process.platform } = this.options;
    const backends = BACKENDS[platform];
    // On Linux the addon only reaches the keyring. Elsewhere, going on without it would give a
    // machine with a working chip a software key for good.
    if (!backends || (!native && platform !== 'linux'))
      throw new DeviceKeyError('UNSUPPORTED', 'This build has no native device key support');

    let degradedReason: DeviceKeyDegradedReason | undefined =
      platform === 'linux' ? 'linux' : undefined;
    for (const backend of backends) {
      const keyId = randomUUID();
      try {
        const publicKey = encodePublicKey(await this.driver(backend).create(keyId));
        const record = {
          backend,
          createdAt: Date.now(),
          degradedReason,
          keyId,
          publicKey,
          version: 1,
        } as const;
        // Some TPMs make a key and then fail to use it.
        await this.signWith(record, SELF_CHECK, randomBytes(32));
        return record;
      } catch (cause) {
        const error = toDeviceKeyError(cause);
        await this.discard(backend, keyId);
        // Before macOS 26, or a chip without it. What comes next is just as well kept.
        if (backend === 'secure-enclave-ml-dsa' && error.code !== 'LOCKED') continue;
        const reason = nextReason(backend, error.code);
        if (!reason) throw error;
        degradedReason = reason;
      }
    }
    throw new DeviceKeyError('FAILED', 'No store on this device could hold the key');
  }

  /** Write the whole record, then put it in place only if no other app did first. */
  private async save(record: DeviceKeyRecord) {
    const temporary = `${this.recordPath}.${record.keyId}`;
    try {
      await mkdir(this.options.directory, { mode: 0o700, recursive: true });
      await writeFile(temporary, JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 });
      await link(temporary, this.recordPath);
    } catch (error) {
      await this.discard(record.backend, record.keyId);
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      await rm(temporary, { force: true });
    }
  }

  /** Nothing refers to this key, so failing to delete it harms nothing. */
  private async discard(backend: DeviceKeyBackend, keyId: string) {
    await this.driver(backend)
      .remove(keyId)
      .catch(() => {});
  }
}
