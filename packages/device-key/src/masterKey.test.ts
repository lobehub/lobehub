import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import shared from './bothLanguages/masterKey.json';
import { deriveFromMasterKey, MasterKeyVault } from './masterKey';
import {
  fromBase64Url,
  isEncryptionKeyOf,
  MASTER_KEY_SHARE_CONTEXT,
  masterKeySharePayload,
  toBase64Url,
  verifySignature,
} from './protocol';
import { DeviceKeyStore } from './store';
import { createMachine } from './testing/machine';

const USER = 'user_ada';

describe('MasterKeyVault', () => {
  let root: string;
  beforeEach(async () => (root = await mkdtemp(path.join(tmpdir(), 'master-key-'))));
  afterEach(() => rm(root, { recursive: true }));

  /** A computer that was added. Apps on it share the machine and the directory. */
  const computer = async (name: string, platform: NodeJS.Platform = 'darwin') => {
    const machine = createMachine();
    const directory = path.join(root, name);
    const app = () => new DeviceKeyStore({ directory, native: machine.native, platform });
    const store = app();
    await store.enroll();
    return { app, directory, machine, store, vault: new MasterKeyVault(store) };
  };
  const files = (directory: string) =>
    readdir(directory).then((names) => names.filter((name) => name.startsWith('encryption-')));

  it.each([
    ['darwin', 'secure-enclave'],
    ['win32', 'tpm'],
    ['linux', 'keyring'],
  ] as const)('should open on %s what it made there', async (platform, backend) => {
    const { directory, vault } = await computer('a', platform);
    const share = await vault.create(USER);
    expect(share.sealedBy).toBe(share.publicKey);
    const masterKey = await vault.open(USER, share);
    expect(masterKey).toHaveLength(32);

    const [file] = await files(directory);
    const text = await readFile(path.join(directory, file), 'utf8');
    expect(JSON.parse(text)).toMatchObject({ backend, mlKem: { sealedSeed: expect.any(String) } });
    expect(text + JSON.stringify(share)).not.toContain(toBase64Url(masterKey));
    if (process.platform !== 'win32')
      expect((await stat(path.join(directory, file))).mode & 0o777).toBe(0o600);
  });

  it('should keep both halves in the Secure Enclave from macOS 26 on', async () => {
    const { directory, machine, store, vault } = await computer('a');
    machine.fail['secure-enclave-ml-kem'] = undefined;
    const share = await vault.create(USER);
    expect(await vault.open(USER, share)).toHaveLength(32);
    const [file] = await files(directory);
    expect(JSON.parse(await readFile(path.join(directory, file), 'utf8'))).toMatchObject({
      mlKem: { keyId: expect.any(String) },
    });

    await store.remove(share.publicKey);
    expect(machine.keys.size).toBe(0);
    expect(await readdir(directory)).toEqual([]);
  });

  it('should give another computer the same master key', async () => {
    const [mac, windows] = [await computer('mac'), await computer('windows', 'win32')];
    const own = await mac.vault.create(USER);
    const device = await windows.store.encryptionKey();
    expect(isEncryptionKeyOf(device.publicKey, device)).toBe(true);

    const share = await mac.vault.share(USER, own, device);
    expect(share).toMatchObject({
      masterKeyId: own.masterKeyId,
      publicKey: device.publicKey,
      sealedBy: own.publicKey,
    });
    expect(await windows.vault.open(USER, share)).toEqual(await mac.vault.open(USER, own));
    await expect(mac.vault.open(USER, share)).rejects.toThrow();
  });

  it('should not encrypt to a key that the device did not sign', async () => {
    const [mac, windows, server] = [await computer('a'), await computer('b'), await computer('c')];
    const own = await mac.vault.create(USER);
    const { publicKey } = await windows.store.encryptionKey();
    const forged = { ...(await server.store.encryptionKey()), publicKey };
    await expect(mac.vault.share(USER, own, forged)).rejects.toMatchObject({ code: 'FAILED' });
  });

  it('should refuse a share that was changed, moved or not signed by its maker', async () => {
    const [mac, other] = [await computer('a'), await computer('b')];
    const share = await mac.vault.create(USER);
    const second = await mac.vault.create(USER);
    expect(second.masterKeyId).not.toBe(share.masterKeyId);
    const sealed = fromBase64Url(share.sealed);
    sealed[sealed.length - 1] ^= 1;

    await expect(mac.vault.open('user_bob', share)).rejects.toThrow();
    for (const change of [
      { sealed: toBase64Url(sealed) },
      { sealed: second.sealed },
      { masterKeyId: second.masterKeyId },
      { sealedBy: (await other.store.encryptionKey()).publicKey },
      { signature: second.signature },
    ])
      await expect(mac.vault.open(USER, { ...share, ...change })).rejects.toThrow();
    // Even with a good signature over it, as the maker of the share could make one.
    for (const change of [{ sealed: second.sealed }, { masterKeyId: second.masterKeyId }]) {
      const changed = { ...share, ...change };
      const { signature } = await mac.store.signAs(
        MASTER_KEY_SHARE_CONTEXT,
        masterKeySharePayload(USER, changed),
      );
      await expect(mac.vault.open(USER, { ...changed, signature })).rejects.toThrow();
    }
  });

  it('should give two apps that ask at once the same encryption key', async () => {
    const { app, directory, machine } = await computer('a');
    const before = machine.keys.size;
    const keys = await Promise.all([app().encryptionKey(), app().encryptionKey()]);
    expect(keys[0].encryptionKey).toBe(keys[1].encryptionKey);
    expect(machine.keys.size).toBe(before + 1);
    expect(await files(directory)).toHaveLength(1);
  });

  it('should have another encryption key once the computer is added again', async () => {
    const { store, vault } = await computer('a');
    const share = await vault.create(USER);
    const before = await store.encryptionKey();
    await store.remove(share.publicKey);
    await store.enroll();
    expect((await store.encryptionKey()).encryptionKey).not.toBe(before.encryptionKey);
    await expect(vault.open(USER, share)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('should tell a locked store from a share that does not open, and change nothing', async () => {
    const { machine, vault } = await computer('a', 'linux');
    const share = await vault.create(USER);
    machine.fail.keyring = 'LOCKED';
    await expect(vault.open(USER, share)).rejects.toMatchObject({ code: 'LOCKED' });
    machine.fail.keyring = undefined;
    expect(await vault.open(USER, share)).toHaveLength(32);
  });

  it('should leave no key behind when the chip cannot decrypt', async () => {
    const { directory, machine, store } = await computer('a', 'win32');
    const agree = machine.native.agree;
    machine.native.agree = async () => {
      throw Object.assign(new Error('no'), { code: 'FAILED' });
    };
    await expect(store.encryptionKey()).rejects.toMatchObject({ code: 'FAILED' });
    expect(machine.keys.size).toBe(1);
    expect(await files(directory)).toEqual([]);
    machine.native.agree = agree;
    expect((await store.encryptionKey()).encryptionKey).toBeTruthy();
  });

  it('should make a new encryption key in place of a damaged record', async () => {
    const { directory, store } = await computer('a');
    const before = await store.encryptionKey();
    await writeFile(path.join(directory, (await files(directory))[0]), '{');
    expect((await store.encryptionKey()).encryptionKey).not.toBe(before.encryptionKey);
  });
});

describe('deriveFromMasterKey', () => {
  it('should stay the same for a purpose, whatever the version of this code', () => {
    const masterKey = new Uint8Array(32).fill(7);
    const hex = (purpose: string) =>
      Buffer.from(deriveFromMasterKey(masterKey, purpose)).toString('hex');
    expect(hex('a')).toBe('28829968e0969194fea483db24efb7493a7718acc6c94b4363504356c28608d9');
    expect(hex('b')).not.toBe(hex('a'));
  });
});

describe('what the server checks', () => {
  const { share, userId, ...device } = shared;
  const valid = (user: string, it: typeof share) =>
    verifySignature({
      context: MASTER_KEY_SHARE_CONTEXT,
      payload: masterKeySharePayload(user, it),
      publicKey: it.sealedBy,
      signature: it.signature,
    });

  it('should be what the devices make', () => {
    expect(isEncryptionKeyOf(share.publicKey, device)).toBe(true);
    expect(valid(userId, share)).toBe(true);
    expect(valid('user_bob', share)).toBe(false);
  });
});
