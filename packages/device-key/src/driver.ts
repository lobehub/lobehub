import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { p256 } from '@noble/curves/nist.js';

import { derToCompact } from './protocol';
import type { DeviceKeyBackend } from './types';

export type DeviceKeyErrorCode =
  /** The store failed for another reason; the message carries the system's status. */
  | 'FAILED'
  /** The person has to unlock the store first, or dismissed the prompt. */
  | 'LOCKED'
  | 'NOT_ENTITLED'
  | 'NOT_FOUND'
  | 'UNSUPPORTED';

export class DeviceKeyError extends Error {
  constructor(
    readonly code: DeviceKeyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DeviceKeyError';
  }
}

/** The native addon (`@lobechat/electron-device-key`); every call runs off the main thread. */
export interface NativeDeviceKey {
  /** Make a key under `keyId`; returns its public key: an uncompressed point, or that of ML-DSA. */
  createKey: (backend: DeviceKeyBackend, keyId: string) => Promise<Uint8Array>;
  deleteKey: (backend: DeviceKeyBackend, keyId: string) => Promise<void>;
  deleteSecret: (keyId: string) => Promise<void>;
  /** Linux keyring. */
  readSecret: (keyId: string) => Promise<string>;
  /** Sign 32 bytes; DER on macOS, r‖s on Windows, and ML-DSA signatures as they are. */
  signDigest: (backend: DeviceKeyBackend, keyId: string, digest: Uint8Array) => Promise<Uint8Array>;
  writeSecret: (keyId: string, secret: string) => Promise<void>;
}

export interface KeyDriver {
  create: (keyId: string) => Promise<Uint8Array>;
  remove: (keyId: string) => Promise<void>;
  /** Over a 32-byte digest: 64 bytes r‖s, or 3309 bytes of ML-DSA-65. */
  sign: (keyId: string, digest: Uint8Array) => Promise<Uint8Array>;
}

const CODES = new Set<string>(['FAILED', 'LOCKED', 'NOT_ENTITLED', 'NOT_FOUND', 'UNSUPPORTED']);

/** Addon errors carry a code; anything else is a plain failure. */
export const toDeviceKeyError = (error: unknown): DeviceKeyError => {
  if (error instanceof DeviceKeyError) return error;
  const { code, message } = error as { code?: string; message?: string };
  return new DeviceKeyError(
    code && CODES.has(code) ? (code as DeviceKeyErrorCode) : 'FAILED',
    message ?? String(error),
  );
};

const nativeDriver = (native: NativeDeviceKey, backend: DeviceKeyBackend): KeyDriver => ({
  create: (keyId) => native.createKey(backend, keyId),
  remove: (keyId) => native.deleteKey(backend, keyId),
  sign: async (keyId, digest) => {
    const signature = await native.signDigest(backend, keyId, digest);
    return backend === 'secure-enclave' || backend === 'keychain'
      ? derToCompact(signature)
      : signature;
  },
});

interface SecretStorage {
  read: (keyId: string) => Promise<string>;
  remove: (keyId: string) => Promise<void>;
  write: (keyId: string, secret: string) => Promise<void>;
}

/** Made and used in this process; `storage` only keeps the secret between uses. */
const softwareDriver = (storage: SecretStorage): KeyDriver => ({
  create: async (keyId) => {
    const secret = p256.utils.randomSecretKey();
    await storage.write(keyId, Buffer.from(secret).toString('base64'));
    const publicKey = p256.getPublicKey(secret, false);
    secret.fill(0);
    return publicKey;
  },
  remove: storage.remove,
  sign: async (keyId, digest) => {
    const secret = new Uint8Array(Buffer.from(await storage.read(keyId), 'base64'));
    try {
      return p256.sign(digest, secret, { format: 'compact', prehash: false });
    } finally {
      secret.fill(0);
    }
  },
});

const fileStorage = (directory: string): SecretStorage => {
  const fileOf = (keyId: string) => path.join(directory, `${keyId}.key`);
  return {
    read: async (keyId) => {
      try {
        return await readFile(fileOf(keyId), 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          throw new DeviceKeyError('NOT_FOUND', 'The key file is gone');
        throw error;
      }
    },
    remove: (keyId) => rm(fileOf(keyId), { force: true }),
    write: async (keyId, secret) => {
      await mkdir(directory, { mode: 0o700, recursive: true });
      await writeFile(fileOf(keyId), secret, { flag: 'wx', mode: 0o600 });
    },
  };
};

const unsupported = async (): Promise<never> => {
  throw new DeviceKeyError('UNSUPPORTED', 'This build has no native device key support');
};

export const createDriver = (
  backend: DeviceKeyBackend,
  { directory, native }: { directory: string; native: NativeDeviceKey | null },
): KeyDriver => {
  if (backend === 'file') return softwareDriver(fileStorage(directory));
  if (!native) return { create: unsupported, remove: unsupported, sign: unsupported };
  if (backend === 'keyring')
    return softwareDriver({
      read: native.readSecret,
      remove: native.deleteSecret,
      write: native.writeSecret,
    });
  return nativeDriver(native, backend);
};
