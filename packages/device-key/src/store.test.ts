import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { p256 } from '@noble/curves/nist.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { DeviceKeyErrorCode, NativeDeviceKey } from './driver';
import { keyAlgorithm, verifySignature } from './protocol';
import { DeviceKeyStore } from './store';
import type { DeviceKeyBackend } from './types';

const failure = (code: DeviceKeyErrorCode) => Object.assign(new Error(code), { code });

/**
 * The stores of one computer; `fail` makes a store refuse, at creation or when signing. A Mac here
 * is older than macOS 26, unless a test lets it have `secure-enclave-ml-dsa`.
 */
const createMachine = () => {
  const keys = new Map<string, Uint8Array>();
  const secrets = new Map<string, string>();
  const fail: Partial<Record<DeviceKeyBackend, DeviceKeyErrorCode>> = {
    'secure-enclave-ml-dsa': 'UNSUPPORTED',
  };
  const failSign: typeof fail = {};
  const refuse = (rules: typeof fail, backend: DeviceKeyBackend) => {
    const code = rules[backend];
    if (code) throw failure(code);
  };
  const native: NativeDeviceKey = {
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

/** Remove the key that the store has now. */
const remove = async (store: DeviceKeyStore) => {
  const status = await store.status();
  return store.remove(status.state === 'not-enrolled' ? undefined : status.publicKey);
};

describe('DeviceKeyStore', () => {
  let directory: string;
  let machine: ReturnType<typeof createMachine>;

  beforeEach(async () => {
    directory = path.join(await mkdtemp(path.join(tmpdir(), 'device-key-')), 'shared');
    machine = createMachine();
  });
  afterEach(() => rm(path.dirname(directory), { recursive: true }));

  const open = (platform: NodeJS.Platform, native: NativeDeviceKey | null = machine.native) =>
    new DeviceKeyStore({ directory, native, platform });

  it.each(['darwin', 'win32'] as const)('should use the chip on %s', async (platform) => {
    const store = open(platform);
    expect(await store.status()).toEqual({ state: 'not-enrolled' });
    const status = await store.enroll();
    expect(status).toMatchObject({ level: 'hardware', state: 'enrolled' });
    expect(status).toHaveProperty('degradedReason', undefined);
    expect(await store.status()).toEqual(status);
  });

  it.each([
    ['ES256', 'UNSUPPORTED'],
    ['ML-DSA-65', undefined],
  ] as const)('should sign with %s so that the public key verifies', async (algorithm, code) => {
    machine.fail['secure-enclave-ml-dsa'] = code;
    const store = open('darwin');
    const status = await store.enroll();
    expect(status).toMatchObject({ level: 'hardware', state: 'enrolled' });
    expect(status).toHaveProperty('degradedReason', undefined);
    const payload = new Uint8Array([1, 2, 3]);
    const signature = await store.sign('test', payload);
    const { publicKey } = status as { publicKey: string };
    expect(keyAlgorithm(publicKey)).toBe(algorithm);
    expect(verifySignature({ context: 'test', payload, publicKey, signature })).toBe(true);
  });

  it('should use P-256 in the chip when its ML-DSA key cannot sign', async () => {
    machine.fail['secure-enclave-ml-dsa'] = undefined;
    machine.failSign['secure-enclave-ml-dsa'] = 'FAILED';
    const status = (await open('darwin').enroll()) as { publicKey: string };
    expect(status).toMatchObject({ level: 'hardware', state: 'enrolled' });
    expect(status).toHaveProperty('degradedReason', undefined);
    expect(keyAlgorithm(status.publicKey)).toBe('ES256');
    expect(machine.keys.size).toBe(1);
  });

  it('should keep the P-256 key of a Mac that can have ML-DSA by now', async () => {
    const before = await open('darwin').enroll();
    machine.fail['secure-enclave-ml-dsa'] = undefined;
    expect(await open('darwin').enroll()).toEqual(before);
  });

  it.each([
    ['win32', 'tpm'],
    ['darwin', 'secure-enclave'],
  ] as const)('should degrade on %s when the chip cannot sign', async (platform, chip) => {
    machine.failSign[chip] = 'FAILED';
    expect(await open(platform).enroll()).toMatchObject({
      degradedReason: 'hardware-unavailable',
      level: 'system',
      state: 'enrolled',
    });
    // The key the chip could not use is not left behind.
    expect(machine.keys.size).toBe(1);
  });

  it('should keep the key in a private file when a macOS build is not signed for the group', async () => {
    machine.fail['secure-enclave'] = 'NOT_ENTITLED';
    machine.fail.keychain = 'NOT_ENTITLED';
    expect(await open('darwin').enroll()).toMatchObject({
      degradedReason: 'app-not-signed',
      level: 'file',
    });
  });

  it('should use the keyring on Linux, and say it is degraded', async () => {
    expect(await open('linux').enroll()).toMatchObject({
      degradedReason: 'linux',
      level: 'system',
    });
    expect(machine.secrets.size).toBe(1);
    expect(await readdir(directory)).toEqual(['identity.json']);
  });

  it.skipIf(process.platform === 'win32').each([
    ['no keyring runs', () => (machine.fail.keyring = 'UNSUPPORTED')],
    ['the addon did not load', () => null],
  ])('should use an owner-only file on Linux when %s', async (_, arrange) => {
    const native = arrange() ? machine.native : null;
    expect(await open('linux', native).enroll()).toMatchObject({
      degradedReason: 'no-keyring',
      level: 'file',
    });
    const files = await readdir(directory);
    expect(files).toHaveLength(2);
    for (const file of files)
      expect((await stat(path.join(directory, file))).mode & 0o777).toBe(0o600);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
  });

  it.each([
    ['linux', 'keyring', 'LOCKED'],
    ['linux', 'keyring', 'FAILED'],
    ['darwin', 'secure-enclave', 'LOCKED'],
    ['darwin', 'secure-enclave-ml-dsa', 'LOCKED'],
  ] as const)('should not enrol lower on %s when %s is %s', async (platform, backend, code) => {
    machine.fail[backend] = code;
    const store = open(platform);
    await expect(store.enroll()).rejects.toMatchObject({ code });
    expect(await store.status()).toEqual({ state: 'not-enrolled' });
  });

  it('should refuse to enrol without the addon where a chip may exist', async () => {
    await expect(open('win32', null).enroll()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('should give two apps that enrol at once the same key', async () => {
    const [a, b] = await Promise.all([open('darwin').enroll(), open('darwin').enroll()]);
    expect(a).toEqual(b);
    expect(machine.keys.size).toBe(1);
    expect(await readdir(directory)).toEqual(['identity.json']);
  });

  it('should report a hardware key that stopped working and never replace it', async () => {
    const store = open('win32');
    const { publicKey, securityCode } = (await store.enroll()) as Record<string, string>;
    machine.failSign.tpm = 'FAILED';
    const broken = { problem: 'key-error', publicKey, securityCode, state: 'unavailable' };
    expect(await store.status()).toEqual(broken);
    expect(await store.enroll()).toEqual(broken);

    machine.failSign.tpm = undefined;
    machine.keys.clear();
    expect(await store.status()).toEqual({ ...broken, problem: 'key-missing' });
  });

  it('should notice that the stored key is another one', async () => {
    const store = open('win32');
    await store.enroll();
    for (const keyId of machine.keys.keys()) machine.keys.set(keyId, new Uint8Array(32).fill(1));
    expect(await store.status()).toMatchObject({ problem: 'key-missing' });
  });

  it('should tell an app that cannot reach the store from a missing key', async () => {
    await open('darwin').enroll();
    machine.fail['secure-enclave'] = 'NOT_ENTITLED';
    const store = open('darwin');
    expect(await store.status()).toMatchObject({ problem: 'app-unsupported' });
    await expect(remove(store)).rejects.toMatchObject({ code: 'NOT_ENTITLED' });
    expect(await open('darwin', null).status()).toMatchObject({ problem: 'app-unsupported' });
    expect(await readdir(directory)).toEqual(['identity.json']);
  });

  it('should remove the key for every app, then enrol with a new one', async () => {
    const store = open('darwin');
    const first = (await store.enroll()) as { securityCode: string };
    expect(await remove(open('darwin'))).toEqual({ keyDeleted: true });
    expect(machine.keys.size).toBe(0);
    expect(await store.status()).toEqual({ state: 'not-enrolled' });
    const second = (await store.enroll()) as { securityCode: string };
    expect(second.securityCode).not.toBe(first.securityCode);
  });

  it('should keep a new key enrolled by the other app while the old one is being deleted', async () => {
    // Otherwise the slow app is held up when it enrols, giving up on ML-DSA.
    machine.fail['secure-enclave-ml-dsa'] = undefined;
    let started = () => {};
    let finish = () => {};
    const deleting = new Promise<void>((resolve) => (started = resolve));
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const slow = open('darwin', {
      ...machine.native,
      deleteKey: async () => {
        started();
        await finished;
      },
    });
    const other = open('darwin');
    await slow.enroll();
    const removing = remove(slow);
    await deleting;
    await remove(other);
    const replacement = await other.enroll();
    finish();
    await removing;
    expect(await slow.status()).toEqual(replacement);
    expect(replacement).toMatchObject({ state: 'enrolled' });
  });

  it('should let a dead chip be removed, and say the key was not deleted', async () => {
    const store = open('win32');
    await store.enroll();
    machine.fail.tpm = 'FAILED';
    expect(await remove(store)).toEqual({ keyDeleted: false });
    expect(await store.status()).toEqual({ state: 'not-enrolled' });
  });

  it('should show a damaged record as a problem, not as a new device', async () => {
    const store = open('darwin');
    await store.enroll();
    const file = path.join(directory, 'identity.json');
    const record = JSON.parse(await readFile(file, 'utf8'));
    for (const text of ['{', JSON.stringify({ ...record, keyId: '../../x' })]) {
      await writeFile(file, text);
      expect(await store.status()).toEqual({ problem: 'record-invalid', state: 'unavailable' });
      expect(await store.enroll()).toMatchObject({ problem: 'record-invalid' });
    }
    await store.remove(undefined);
    expect(await store.status()).toEqual({ state: 'not-enrolled' });
  });

  it('should keep a key that replaced the one to remove before the removal began', async () => {
    const store = open('darwin');
    const first = (await store.enroll()) as { publicKey: string };
    const other = open('darwin');
    await remove(other);
    const replacement = await other.enroll();
    await store.remove(first.publicKey);
    await store.remove(undefined);
    expect(await store.status()).toEqual(replacement);
    expect(machine.keys.size).toBe(1);
  });
});
