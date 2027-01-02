import { createECDH, createHash, randomBytes } from 'node:crypto';

import { p256 } from '@noble/curves/nist.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

import type { DeviceKeyErrorCode, NativeDeviceKey } from '../driver';
import type { AgreementBackend, DeviceKeyBackend } from '../types';

const failure = (code: DeviceKeyErrorCode) => Object.assign(new Error(code), { code });

/**
 * The stores of one computer; `fail` makes a store refuse, at creation or when signing. A Mac here
 * is older than macOS 26, unless a test lets it have `secure-enclave-ml-dsa` and
 * `secure-enclave-ml-kem`.
 */
export const createMachine = () => {
  const keys = new Map<string, Uint8Array>();
  const secrets = new Map<string, string>();
  const fail: Partial<Record<AgreementBackend | DeviceKeyBackend, DeviceKeyErrorCode>> = {
    'secure-enclave-ml-dsa': 'UNSUPPORTED',
    'secure-enclave-ml-kem': 'UNSUPPORTED',
  };
  const failSign: typeof fail = {};
  const refuse = (rules: typeof fail, backend: AgreementBackend | DeviceKeyBackend) => {
    const code = rules[backend];
    if (code) throw failure(code);
  };
  const native: NativeDeviceKey = {
    agree: async (backend, keyId, peer) => {
      refuse(fail, backend);
      const secret = keys.get(keyId);
      if (!secret) throw failure('NOT_FOUND');
      if (backend === 'secure-enclave-ml-kem')
        return ml_kem768.decapsulate(peer, ml_kem768.keygen(secret).secretKey);
      const x = createECDH('prime256v1');
      x.setPrivateKey(secret);
      return createHash('sha256').update(x.computeSecret(peer)).digest();
    },
    createAgreementKey: async (backend, keyId) => {
      refuse(fail, backend);
      if (backend === 'secure-enclave-ml-kem') {
        const seed = new Uint8Array(randomBytes(64));
        keys.set(keyId, seed);
        return ml_kem768.keygen(seed).publicKey;
      }
      const secret = p256.utils.randomSecretKey();
      keys.set(keyId, secret);
      return p256.getPublicKey(secret, false);
    },
    createKey: async (backend, keyId) => {
      refuse(fail, backend);
      const secret = p256.utils.randomSecretKey();
      keys.set(keyId, secret);
      if (backend === 'secure-enclave-ml-dsa') return ml_dsa65.keygen(secret).publicKey;
      return p256.getPublicKey(secret, false);
    },
    deleteKey: async (backend, keyId) => {
      refuse(fail, backend);
      if (!keys.delete(keyId)) throw failure('NOT_FOUND');
    },
    deleteSecret: async (keyId) => {
      refuse(fail, 'keyring');
      secrets.delete(keyId);
    },
    readSecret: async (keyId) => {
      refuse(fail, 'keyring');
      const secret = secrets.get(keyId);
      if (!secret) throw failure('NOT_FOUND');
      return secret;
    },
    signDigest: async (backend, keyId, digest) => {
      refuse(fail, backend);
      refuse(failSign, backend);
      const secret = keys.get(keyId);
      if (!secret) throw failure('NOT_FOUND');
      if (backend === 'secure-enclave-ml-dsa')
        return ml_dsa65.sign(digest, ml_dsa65.keygen(secret).secretKey);
      const windows = backend === 'tpm' || backend === 'cng';
      return p256.sign(digest, secret, { format: windows ? 'compact' : 'der', prehash: false });
    },
    writeSecret: async (keyId, secret) => {
      refuse(fail, 'keyring');
      secrets.set(keyId, secret);
    },
  };
  return { fail, failSign, keys, native, secrets };
};
