import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  isEncryptionKeyOf,
  parseRecoveryCode,
  REGISTER_CONTEXT,
  toBase64Url,
  verifySignature,
} from '@lobechat/device-key';
import { sealPasskeyAnswer } from '@lobechat/device-key/passkey';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import DeviceSecuritySrv from '../deviceSecuritySrv';

const mocks = vi.hoisted(() => ({
  home: '',
  // A Linux desktop: the addon only offers the keyring there, kept here in memory.
  keyring: new Map<string, string>(),
  locked: false,
  /** What the system answers when a passkey is asked for. */
  passkey: undefined as undefined | ((query: any) => Promise<Uint8Array>),
  server: 'https://app.lobehub.com',
}));

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => mocks.home,
  hostname: () => 'desk',
}));
vi.mock('@/const/env', () => ({ isDev: false }));
vi.mock('@lobechat/electron-device-key', () => {
  const guard = () => {
    if (mocks.locked) throw Object.assign(new Error('locked'), { code: 'LOCKED' });
  };
  return {
    native: {
      deriveFromPasskey: (query: any) => mocks.passkey!(query),
      deleteSecret: async (id: string) => {
        guard();
        mocks.keyring.delete(id);
      },
      readSecret: async (id: string) => {
        guard();
        return mocks.keyring.get(id)!;
      },
      writeSecret: async (id: string, secret: string) => {
        guard();
        mocks.keyring.set(id, secret);
      },
    },
  };
});

vi.mock('../gatewayConnectionSrv', () => ({ default: class {} }));
vi.mock('@/controllers/RemoteServerConfigCtr', () => ({ default: class {} }));

const createService = () =>
  new DeviceSecuritySrv({
    browserManager: {
      getMainWindow: () => ({ browserWindow: { getNativeWindowHandle: () => Buffer.alloc(8, 1) } }),
    },
    getController: () => ({ getRemoteServerUrl: async () => mocks.server }),
    getService: () => ({ resolveCurrentDeviceId: async () => 'personal-id' }),
  } as unknown as App);

describe('DeviceSecuritySrv', () => {
  const platform = process.platform;

  beforeEach(async () => {
    mocks.home = await mkdtemp(path.join(tmpdir(), 'device-security-'));
    mocks.keyring.clear();
    mocks.locked = false;
    Object.defineProperty(process, 'platform', { value: 'linux' });
  });
  afterEach(async () => {
    Object.defineProperty(process, 'platform', { value: platform });
    await rm(mocks.home, { recursive: true });
  });

  it('should let a second app see the computer the first one added, and remove it for both', async () => {
    const [lobehub, lobot] = [createService(), createService()];
    const { failure, status } = await lobehub.enroll();
    expect(failure).toBeUndefined();
    expect(status).toMatchObject({ level: 'system', state: 'enrolled' });
    expect(await lobot.getStatus()).toEqual(status);
    expect(await readdir(path.join(mocks.home, '.lobehub'))).toEqual(['device-security']);

    expect(await lobot.remove((status as { publicKey: string }).publicKey)).toEqual({
      failure: undefined,
      status: { state: 'not-enrolled' },
    });
    expect(await lobehub.getStatus()).toEqual({ state: 'not-enrolled' });
  });

  it('should report a locked keyring and change nothing', async () => {
    const service = createService();
    mocks.locked = true;
    expect(await service.enroll()).toEqual({
      failure: 'locked',
      status: { state: 'not-enrolled' },
    });

    mocks.locked = false;
    const { status } = await service.enroll();
    mocks.locked = true;
    expect(await service.remove((status as { publicKey: string }).publicKey)).toMatchObject({
      failure: 'locked',
      status: { problem: 'key-error', state: 'unavailable' },
    });
    mocks.locked = false;
    expect(await service.getStatus()).toEqual(status);
  });

  it('should prove to the server that it has the key, and say why it cannot', async () => {
    const service = createService();
    const payload = new Uint8Array(32).fill(1);
    expect(await service.prove(toBase64Url(payload))).toEqual({ failure: 'failed' });

    const { status } = await service.enroll();
    const { proof } = (await service.prove(toBase64Url(payload))) as { proof: any };
    expect(proof).toMatchObject({
      degradedReason: 'linux',
      deviceId: 'personal-id',
      level: 'system',
      name: 'desk',
      platform: 'linux',
      publicKey: (status as { publicKey: string }).publicKey,
    });
    expect(verifySignature({ ...proof, context: REGISTER_CONTEXT, payload })).toBe(true);
    expect(isEncryptionKeyOf(proof.publicKey, proof)).toBe(true);

    expect(await service.prove('not base64!')).toEqual({ failure: 'failed' });
  });

  it('should make the master key, and give it to another computer', async () => {
    const first = createService();
    await first.enroll();
    const { share: own } = (await first.createMasterKey('ada')) as { share: any };
    expect(await first.checkMasterKey('ada', own)).toEqual({});
    expect(await first.checkMasterKey('bob', own)).toEqual({ failure: 'failed' });

    const firstHome = mocks.home;
    mocks.home = await mkdtemp(path.join(tmpdir(), 'device-security-'));
    try {
      const second = createService();
      await second.enroll();
      const { proof } = (await second.prove(toBase64Url(new Uint8Array(32)))) as { proof: any };
      const { share } = (await first.shareMasterKey('ada', own, proof)) as { share: any };
      expect(await second.checkMasterKey('ada', share)).toEqual({});
      expect(await second.checkMasterKey('ada', own)).toEqual({ failure: 'failed' });
      // A server that hands out its own encryption key for that computer gets nothing.
      const { proof: server } = (await first.prove(toBase64Url(new Uint8Array(32)))) as any;
      expect(
        await first.shareMasterKey('ada', own, { ...server, publicKey: proof.publicKey }),
      ).toEqual({ failure: 'failed' });
    } finally {
      await rm(mocks.home, { recursive: true });
      mocks.home = firstHome;
    }

    mocks.locked = true;
    expect(await first.checkMasterKey('ada', own)).toEqual({ failure: 'locked' });
    expect(await first.createMasterKey('ada')).toEqual({ failure: 'locked' });
  });

  it('should get the master key back on a computer that never had it', async () => {
    const first = createService();
    await first.enroll();
    const { share: own } = (await first.createMasterKey('ada')) as { share: any };
    const passkey = { credentialId: 'key_1', derived: new Uint8Array(32).fill(7), name: 'Phone' };
    const ask = async (service: DeviceSecuritySrv) => {
      const { encryptionKey, id, name } = service.requestPasskey();
      expect(name).toBe('desk');
      return { answer: await sealPasskeyAnswer(encryptionKey, passkey), requestId: id };
    };

    const made = (await first.createRecoveryCode({ own, userId: 'ada' })) as any;
    const added = (await first.addPasskeyRecovery({
      ...(await ask(first)),
      own,
      userId: 'ada',
    })) as any;
    expect(added).toMatchObject({ name: 'Phone', recovery: { id: 'key_1', kind: 'passkey' } });
    // The server gets one half of the code only when it is used, and never the other.
    const sent = JSON.stringify(made.recovery);
    for (const half of made.code.replaceAll('-', '').match(/.{25}/g))
      expect(sent).not.toContain(half);

    const firstHome = mocks.home;
    mocks.home = await mkdtemp(path.join(tmpdir(), 'device-security-'));
    try {
      const second = createService();
      await second.enroll();
      const recover = (recovery: any, secret: any) =>
        second.recoverMasterKey({ recovery, secret, userId: 'ada' });

      const byCode = (await recover(made.recovery, { code: made.code })) as any;
      expect(byCode.share.masterKeyId).toBe(own.masterKeyId);
      expect(await second.checkMasterKey('ada', byCode.share)).toEqual({});

      const answer = await ask(second);
      expect(await second.readPasskeyAuth(answer)).toEqual({
        auth: expect.any(String),
        credentialId: 'key_1',
      });
      const byPasskey = (await recover(added.recovery, answer)) as any;
      expect(await second.checkMasterKey('ada', byPasskey.share)).toEqual({});

      // The answer is for one request only.
      expect(await recover(added.recovery, answer)).toEqual({ failure: 'failed' });
      expect(await recover(added.recovery, { code: made.code })).toEqual({ failure: 'mismatch' });
      expect(await recover(made.recovery, { code: 'x' })).toEqual({ failure: 'mismatch' });
      expect(parseRecoveryCode(made.code)).toBeDefined();
    } finally {
      await rm(mocks.home, { recursive: true });
      mocks.home = firstHome;
    }
  });

  it('should use a passkey in the app like one that the browser answered with', async () => {
    const service = createService();
    await service.enroll();
    const { share: own } = (await service.createMasterKey('ada')) as { share: any };
    const derived = new Uint8Array(32).fill(7);
    const credentialId = toBase64Url(new Uint8Array([1, 2, 3]));
    const ask = { passkeys: [{ id: credentialId, name: 'Phone' }], rpId: 'lobehub.com' };
    mocks.passkey = vi.fn(async () => new Uint8Array([...derived, 1, 2, 3]));

    const here = (await service.usePasskey(ask)) as any;
    expect(here.state).toBe('answered');
    const added = (await service.addPasskeyRecovery({
      answer: here.answer,
      own,
      requestId: here.requestId,
      userId: 'ada',
    })) as any;
    expect(added).toMatchObject({ name: 'Phone', recovery: { id: credentialId, kind: 'passkey' } });

    // The same passkey in the browser opens what was kept with it here.
    const { encryptionKey, id } = service.requestPasskey();
    const answer = await sealPasskeyAnswer(encryptionKey, { credentialId, derived, name: 'Phone' });
    const back = (await service.recoverMasterKey({
      recovery: added.recovery,
      secret: { answer, requestId: id },
      userId: 'ada',
    })) as any;
    expect(back.share.masterKeyId).toBe(own.masterKeyId);

    mocks.passkey = async () => {
      throw Object.assign(new Error('dismissed'), { code: 'ENDED' });
    };
    expect(await service.usePasskey(ask)).toEqual({ state: 'ended' });
    mocks.passkey = vi.fn();
    expect(await service.usePasskey({ ...ask, rpId: 'bank.com' })).toEqual({
      state: 'unavailable',
    });
    expect(mocks.passkey).not.toHaveBeenCalled();
  });

  it('should not open the keyring because the app started', async () => {
    const service = createService();
    await service.enroll();
    const status = vi.spyOn(service['store'], 'status');
    await service.checkAtStartup();
    expect(status).not.toHaveBeenCalled();
  });

  it('should survive a record it cannot read at startup', async () => {
    const service = createService();
    await service.enroll();
    const file = path.join(mocks.home, '.lobehub', 'device-security', 'identity.json');
    await writeFile(file, 'broken');
    await expect(service.checkAtStartup()).resolves.toBeUndefined();
  });
});
