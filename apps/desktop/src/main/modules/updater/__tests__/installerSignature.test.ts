import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canonicalJson } from '~common/signedJson';

import {
  installerPayload,
  type InstallerUpdateInfo,
  requireSignedInstallers,
  SIGNATURE_FIELD,
  type SignableUpdater,
  verifyInstallerInfo,
} from '../installerSignature';

// The shell guards its own rescue/startup update paths with a CommonJS copy, and release CI
// signs with that copy's payload. Both must agree on every manifest.
const shell = createRequire(import.meta.url)(
  '../../../../../shell/rescue/installerSignature.js',
) as {
  SIGNATURE_FIELD: string;
  installerPayload: typeof installerPayload;
  verifyInstallerInfo: typeof verifyInstallerInfo;
};

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();

const sha512 = (content: Buffer) => createHash('sha512').update(content).digest('base64');
const INSTALLER = Buffer.from('signed installer bytes');

const manifest = (overrides: InstallerUpdateInfo = {}): InstallerUpdateInfo => ({
  files: [{ sha512: sha512(INSTALLER) }],
  sha512: sha512(INSTALLER),
  version: '2.0.0',
  ...overrides,
});

const signed = (info: InstallerUpdateInfo): InstallerUpdateInfo => ({
  ...info,
  [SIGNATURE_FIELD]: sign(
    null,
    Buffer.from(canonicalJson(installerPayload(info))),
    privateKey,
  ).toString('base64'),
});

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'installer-signature-'));
});
afterEach(() => {
  fs.rmSync(tmp, { force: true, recursive: true });
});

describe('installer signature', () => {
  it('matches the shell implementation', () => {
    expect(shell.SIGNATURE_FIELD).toBe(SIGNATURE_FIELD);
    const cases: (InstallerUpdateInfo | undefined)[] = [
      signed(manifest()),
      manifest(),
      { ...signed(manifest()), version: '9.9.9' },
      signed({ sha512: sha512(INSTALLER), version: '2.0.0' }),
      { ...signed(manifest()), files: [{ sha512: 'x' }] },
      { ...signed(manifest()), version: 2 },
      undefined,
    ];
    for (const info of cases) {
      expect(shell.installerPayload(info)).toEqual(installerPayload(info));
      expect(shell.verifyInstallerInfo(info, publicKeyPem)).toBe(
        verifyInstallerInfo(info, publicKeyPem),
      );
    }
    expect(verifyInstallerInfo(signed(manifest()), publicKeyPem)).toBeNull();
  });

  it('only lets signed installers through the Windows updater', async () => {
    const original = vi.fn(async function (this: SignableUpdater, options: any) {
      const file = path.join(tmp, 'installer.exe');
      fs.writeFileSync(file, options.content);
      const problem = await this.verifySignature(file);
      if (problem) throw new Error(problem);
      return [file];
    });
    const updater: SignableUpdater = {
      disableWebInstaller: false,
      doDownloadUpdate: original,
      verifySignature: async () => null,
    };
    expect(requireSignedInstallers(updater, { platform: 'darwin', publicKey: publicKeyPem })).toBe(
      false,
    );
    expect(requireSignedInstallers(updater, { platform: 'win32', publicKey: undefined })).toBe(
      false,
    );
    expect(requireSignedInstallers(updater, { platform: 'win32', publicKey: publicKeyPem })).toBe(
      true,
    );
    expect(updater.disableWebInstaller).toBe(true);

    const download = (info: InstallerUpdateInfo, content: Buffer) =>
      updater.doDownloadUpdate({ content, updateInfoAndProvider: { info } } as any);

    await expect(download(signed(manifest()), INSTALLER)).resolves.toHaveLength(1);
    await expect(download(manifest(), INSTALLER)).rejects.toMatchObject({
      code: 'ERR_UPDATER_INVALID_SIGNATURE',
    });
    await expect(download(signed(manifest()), Buffer.from('tampered'))).rejects.toThrow(
      /does not match/,
    );
    expect(original).toHaveBeenCalledTimes(2);
  });
});
