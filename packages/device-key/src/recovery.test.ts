import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import shared from './bothLanguages/masterKeyRecovery.json';
import { MasterKeyVault, RecoveryMismatchError } from './masterKey';
import { passkeyConfirmCode, passkeyRequestId, sealPasskeyAnswer } from './passkey';
import { PasskeyRequests } from './passkeyRequests';
import { fromBase64Url, toBase64Url, verifySignature } from './protocol';
import {
  createRecoveryCode,
  hashOfAuth,
  MASTER_KEY_RECOVERY_CONTEXT,
  masterKeyRecoveryPayload,
  parseRecoveryCode,
  recoverySecretOfPasskey,
} from './recovery';
import { DeviceKeyStore } from './store';
import { createMachine } from './testing/machine';

const USER = 'user_ada';
const WAY = { id: 'code', kind: 'code' } as const;

describe('recovery code', () => {
  it('should be new every time and parse to two independent halves', () => {
    const code = createRecoveryCode();
    expect(code).toMatch(/^([\dA-HJKMNP-TV-Z]{5}-){9}[\dA-HJKMNP-TV-Z]{5}$/);
    expect(createRecoveryCode()).not.toBe(code);

    const plain = code.replaceAll('-', '');
    const { auth, secret } = parseRecoveryCode(code)!;
    expect(auth).toBe(plain.slice(0, 25));
    expect(new TextDecoder().decode(secret)).toBe(plain.slice(25));
  });

  it('should read what a person typed', () => {
    const code = '01ABC-'.repeat(10).slice(0, -1);
    const typed = ` ${code.toLowerCase().replaceAll('0', 'o').replaceAll('1', 'l').replaceAll('-', ' ')}\n`;
    expect(parseRecoveryCode(typed)).toEqual(parseRecoveryCode(code));
  });

  it.each(['', '01ABC', '01ABC-'.repeat(11), `${'01ABC-'.repeat(9)}01AB!`, 'U'.repeat(50)])(
    'should not take %j',
    (code) => expect(parseRecoveryCode(code)).toBeUndefined(),
  );
});

describe('recovery secret of a passkey', () => {
  it('should stay the same, whatever the version of this code', () => {
    const { auth, secret } = recoverySecretOfPasskey(new Uint8Array(32).fill(7));
    expect({ auth, secret: toBase64Url(secret) }).toMatchInlineSnapshot(`
      {
        "auth": "_q4IueWiPg9hSqhDe-H2xsNbQrxfCnkCFQcpk7M5vqk",
        "secret": "crovhixtoeH13PVvQ20EMCaSHdIf4Y_zhi2BF8WfMFM",
      }
    `);
  });
});

describe('MasterKeyVault recovery', () => {
  let root: string;
  beforeEach(async () => (root = await mkdtemp(path.join(tmpdir(), 'recovery-'))));
  afterEach(() => rm(root, { recursive: true }));

  const computer = async (name: string) => {
    const store = new DeviceKeyStore({
      directory: path.join(root, name),
      native: createMachine().native,
      platform: 'darwin',
    });
    await store.enroll();
    return new MasterKeyVault(store);
  };

  it('should bring the master key to a new computer without the old one', async () => {
    const [old, fresh] = [await computer('old'), await computer('new')];
    const own = await old.create(USER);
    const code = parseRecoveryCode(createRecoveryCode())!;
    const { authHash, sealedBy, signature, ...sealed } = await old.keepForRecovery(
      USER,
      own,
      WAY,
      code,
    );
    expect(authHash).toBe(hashOfAuth(code.auth));
    expect(JSON.stringify(sealed)).not.toContain(code.auth);

    const share = await fresh.recover(USER, sealed, code);
    expect(share.masterKeyId).toBe(own.masterKeyId);
    expect(share.sealedBy).toBe(share.publicKey);
    expect(await fresh.open(USER, share)).toEqual(await old.open(USER, own));
    expect(
      verifySignature({
        context: MASTER_KEY_RECOVERY_CONTEXT,
        payload: masterKeyRecoveryPayload(USER, { ...sealed, authHash }),
        publicKey: sealedBy,
        signature,
      }),
    ).toBe(true);
  });

  it('should tell a wrong secret, and one that was kept for something else', async () => {
    const vault = await computer('a');
    const own = await vault.create(USER);
    const code = parseRecoveryCode(createRecoveryCode())!;
    const sealed = await vault.keepForRecovery(USER, own, WAY, code);
    const other = { ...code, secret: parseRecoveryCode(createRecoveryCode())!.secret };

    await expect(vault.recover(USER, sealed, other)).rejects.toThrow(RecoveryMismatchError);
    await expect(vault.recover('user_bob', sealed, code)).rejects.toThrow(RecoveryMismatchError);
    for (const change of [
      { id: 'another' },
      { kind: 'passkey' as const },
      { masterKeyId: (await vault.create(USER)).masterKeyId },
      { sealed: '' },
    ])
      await expect(vault.recover(USER, { ...sealed, ...change }, code)).rejects.toThrow(
        RecoveryMismatchError,
      );
  });
});

describe('PasskeyRequests', () => {
  const answer = {
    credentialId: 'credential',
    derived: new Uint8Array(32).fill(7),
    name: 'Chrome · macOS',
  };

  it('should read what the page answered', async () => {
    const requests = new PasskeyRequests();
    const { confirmCode, encryptionKey, id } = requests.create();
    expect(id).toBe(passkeyRequestId(encryptionKey));
    expect(confirmCode).toBe(passkeyConfirmCode(encryptionKey));
    expect(confirmCode).toMatch(/^\d{6}$/);
    expect(await requests.read(id, await sealPasskeyAnswer(encryptionKey, answer))).toEqual({
      credentialId: 'credential',
      name: 'Chrome · macOS',
      ...recoverySecretOfPasskey(answer.derived),
    });
  });

  it('should not read an answer to another request', async () => {
    const requests = new PasskeyRequests();
    const first = requests.create();
    const sealed = await sealPasskeyAnswer(first.encryptionKey, answer);
    const second = requests.create();
    await expect(requests.read(first.id, sealed)).rejects.toThrow();
    await expect(requests.read(second.id, sealed)).rejects.toThrow();
  });
});

describe('what the server checks', () => {
  it('should be what the devices make', () => {
    const { auth, recovery, userId } = shared;
    expect(hashOfAuth(auth)).toBe(recovery.authHash);
    expect(fromBase64Url(recovery.sealed)).toHaveLength(80);
    expect(
      verifySignature({
        context: MASTER_KEY_RECOVERY_CONTEXT,
        payload: masterKeyRecoveryPayload(userId, recovery as any),
        publicKey: recovery.sealedBy,
        signature: recovery.signature,
      }),
    ).toBe(true);
  });
});
