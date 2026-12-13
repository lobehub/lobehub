import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canonicalJson } from '../core-loader.js';
import {
  installerPayload,
  requireSignedInstallers,
  SIGNATURE_FIELD,
  verifyInstallerInfo,
} from '../rescue/installerSignature.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' });
const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' });

const sha512 = (content) => createHash('sha512').update(content).digest('base64');
const INSTALLER = Buffer.from('signed installer bytes');

const manifest = (overrides = {}) => ({
  files: [{ sha512: sha512(INSTALLER), size: INSTALLER.length, url: 'LobeHub-2.0.0-setup.exe' }],
  path: 'LobeHub-2.0.0-setup.exe',
  releaseDate: '2026-12-01T00:00:00.000Z',
  sha512: sha512(INSTALLER),
  version: '2.0.0',
  ...overrides,
});

const signed = (info) => ({
  ...info,
  [SIGNATURE_FIELD]: sign(
    null,
    Buffer.from(canonicalJson(installerPayload(info))),
    privateKey,
  ).toString('base64'),
});

let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'installer-signature-'));
});
afterEach(() => {
  fs.rmSync(tmp, { force: true, recursive: true });
});

describe('verifyInstallerInfo', () => {
  it('accepts a manifest signed by the release key', () => {
    expect(verifyInstallerInfo(signed(manifest()), publicKeyPem)).toBeNull();
  });

  it('ignores fields outside the signed payload (url prefixes, release notes)', () => {
    const info = signed(manifest());
    info.files[0].url = `2.0.0/${info.files[0].url}`;
    info.releaseNotes = 'notes';
    expect(verifyInstallerInfo(info, publicKeyPem)).toBeNull();
  });

  it('rejects an unsigned manifest', () => {
    expect(verifyInstallerInfo(manifest(), publicKeyPem)).toMatch(/not signed/);
  });

  it('rejects a manifest signed by another key', () => {
    expect(verifyInstallerInfo(signed(manifest()), other)).toMatch(/invalid/);
  });

  it('rejects a manifest whose installer hash was swapped', () => {
    const info = signed(manifest());
    info.files[0].sha512 = sha512(Buffer.from('other installer'));
    expect(verifyInstallerInfo(info, publicKeyPem)).toMatch(/invalid/);
  });

  it('rejects a manifest whose version was changed', () => {
    const info = { ...signed(manifest()), version: '9.9.9' };
    expect(verifyInstallerInfo(info, publicKeyPem)).toMatch(/invalid/);
  });

  it('rejects a malformed manifest', () => {
    const info = signed(manifest());
    expect(verifyInstallerInfo({ ...info, version: 2 }, publicKeyPem)).toMatch(/malformed/);
    expect(verifyInstallerInfo(undefined, publicKeyPem)).toMatch(/not signed/);
  });
});

const fakeUpdater = () => {
  const updater = {
    disableWebInstaller: false,
    doDownloadUpdate: vi.fn(async function (options) {
      // electron-updater downloads, then asks verifySignature before accepting the file
      const file = path.join(tmp, 'installer.exe');
      fs.writeFileSync(file, options.content ?? INSTALLER);
      const problem = await this.verifySignature(file);
      if (problem) throw new Error(problem);
      return [file];
    }),
    verifySignature: vi.fn(async () => null),
  };
  return updater;
};

const download = (updater, info, content) =>
  updater.doDownloadUpdate({ content, updateInfoAndProvider: { info } });

describe('requireSignedInstallers', () => {
  it('leaves non-Windows updaters and keyless builds untouched', () => {
    const updater = fakeUpdater();
    const { doDownloadUpdate, verifySignature } = updater;
    expect(requireSignedInstallers(updater, { platform: 'linux', publicKey: publicKeyPem })).toBe(
      false,
    );
    expect(requireSignedInstallers(updater, { platform: 'win32', publicKey: '' })).toBe(false);
    expect(updater.doDownloadUpdate).toBe(doDownloadUpdate);
    expect(updater.verifySignature).toBe(verifySignature);
  });

  it('downloads and accepts an installer from a signed manifest', async () => {
    const updater = fakeUpdater();
    requireSignedInstallers(updater, { platform: 'win32', publicKey: publicKeyPem });
    expect(updater.disableWebInstaller).toBe(true);
    await expect(download(updater, signed(manifest()))).resolves.toHaveLength(1);
  });

  it('refuses to download from an unsigned manifest', async () => {
    const updater = fakeUpdater();
    const original = updater.doDownloadUpdate;
    requireSignedInstallers(updater, { platform: 'win32', publicKey: publicKeyPem });
    await expect(download(updater, manifest())).rejects.toMatchObject({
      code: 'ERR_UPDATER_INVALID_SIGNATURE',
    });
    expect(original).not.toHaveBeenCalled();
  });

  it('rejects a downloaded installer that does not match the signed hash', async () => {
    const updater = fakeUpdater();
    requireSignedInstallers(updater, { platform: 'win32', publicKey: publicKeyPem });
    await expect(download(updater, signed(manifest()), Buffer.from('tampered'))).rejects.toThrow(
      /does not match/,
    );
  });

  it('does not trust a previous manifest after a failed verification', async () => {
    const updater = fakeUpdater();
    requireSignedInstallers(updater, { platform: 'win32', publicKey: publicKeyPem });
    await download(updater, signed(manifest()));
    await expect(download(updater, manifest())).rejects.toThrow();
    await expect(updater.verifySignature(path.join(tmp, 'installer.exe'))).resolves.toMatch(
      /not verified/,
    );
  });

  it('wraps an updater only once across repeated configuration', async () => {
    const updater = fakeUpdater();
    requireSignedInstallers(updater, { platform: 'win32', publicKey: publicKeyPem });
    const wrapped = updater.doDownloadUpdate;
    requireSignedInstallers(updater, { platform: 'win32', publicKey: publicKeyPem });
    expect(updater.doDownloadUpdate).toBe(wrapped);
  });

  it('hooks methods the vendored electron-updater NsisUpdater still has', () => {
    const updaterPath = fileURLToPath(new URL('../rescue/electron-updater.cjs', import.meta.url));
    const require = createRequire(updaterPath);
    const electronPath = require.resolve('electron');
    const cached = require.cache[electronPath];
    require.cache[electronPath] = { exports: {}, id: electronPath, loaded: true };
    try {
      const { NsisUpdater } = require(updaterPath);
      expect(typeof NsisUpdater.prototype.doDownloadUpdate).toBe('function');
      expect(typeof NsisUpdater.prototype.verifySignature).toBe('function');
    } finally {
      if (cached) require.cache[electronPath] = cached;
      else delete require.cache[electronPath];
    }
  });
});
