import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { REGISTER_CONTEXT, toBase64Url, verifySignature } from '@lobechat/device-key';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import DeviceSecuritySrv from '../deviceSecuritySrv';

const mocks = vi.hoisted(() => ({
  home: '',
  // A Linux desktop: the addon only offers the keyring there, kept here in memory.
  keyring: new Map<string, string>(),
  locked: false,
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

const createService = () =>
  new DeviceSecuritySrv({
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

    expect(await service.prove('not base64!')).toEqual({ failure: 'failed' });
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
