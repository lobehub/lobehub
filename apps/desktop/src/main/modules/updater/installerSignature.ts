import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

import { verifyManifestSignature } from '~common/signedJson';

/**
 * Release CI signs the Windows update manifest (latest.yml / canary.yml) with the Core OTA
 * Ed25519 key and stores the signature in this field, so a download can be tied to a LobeHub
 * release.
 *
 * Mirrors apps/desktop/shell/rescue/installerSignature.js, which guards the shell's own
 * update paths; the two must accept exactly the same manifests.
 */
export const SIGNATURE_FIELD = 'lobehubSignature';
const PAYLOAD_KIND = 'desktop-installer';

interface InstallerFile {
  sha512?: unknown;
}

export interface InstallerUpdateInfo {
  [SIGNATURE_FIELD]?: unknown;
  files?: InstallerFile[];
  sha512?: unknown;
  version?: unknown;
}

const installerHashes = (info: InstallerUpdateInfo | undefined) =>
  (Array.isArray(info?.files) && info.files.length > 0 ? info.files : [info ?? {}]).map(
    (file) => file.sha512,
  );

/** The exact object release CI signs. */
export const installerPayload = (info: InstallerUpdateInfo | undefined) => ({
  kind: PAYLOAD_KIND,
  sha512: installerHashes(info),
  version: info?.version,
});

/** Returns why the manifest cannot be trusted, or null when it carries a valid signature. */
export const verifyInstallerInfo = (
  info: InstallerUpdateInfo | undefined,
  publicKey: string,
): string | null => {
  const signature = info?.[SIGNATURE_FIELD];
  if (typeof signature !== 'string' || !signature) return 'the update manifest is not signed';
  const hashes = installerHashes(info);
  if (typeof info?.version !== 'string' || hashes.some((hash) => typeof hash !== 'string')) {
    return 'the update manifest is malformed';
  }
  return verifyManifestSignature({ ...installerPayload(info), signature }, publicKey)
    ? null
    : 'the update manifest signature is invalid';
};

const hashFile = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const hash = createHash('sha512');
    createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('base64')));
  });

interface DownloadOptions {
  updateInfoAndProvider?: { info?: InstallerUpdateInfo };
}

/** The electron-updater internals this guard replaces (NsisUpdater). */
export interface SignableUpdater {
  __signedInstallers?: boolean;
  disableWebInstaller: boolean;
  doDownloadUpdate: (options: DownloadOptions) => Promise<unknown>;
  verifySignature: (file: string) => Promise<string | null>;
}

/**
 * Makes an electron-updater NsisUpdater refuse installers that release CI did not sign.
 * Builds without a release key (local and PR builds) keep the unsigned behaviour.
 */
export const requireSignedInstallers = (
  updater: SignableUpdater,
  { platform = process.platform, publicKey }: { platform?: string; publicKey?: string },
): boolean => {
  if (platform !== 'win32' || !publicKey) return false;
  if (updater.__signedInstallers) return true;
  if (
    typeof updater.doDownloadUpdate !== 'function' ||
    typeof updater.verifySignature !== 'function'
  ) {
    throw new Error('This updater cannot verify installer signatures');
  }

  const download = updater.doDownloadUpdate;
  let trusted: Set<unknown> | undefined;
  // Web installers download a second package that the signed manifest does not cover.
  updater.disableWebInstaller = true;
  updater.doDownloadUpdate = function (this: SignableUpdater, options) {
    trusted = undefined;
    const info = options?.updateInfoAndProvider?.info;
    const problem = verifyInstallerInfo(info, publicKey);
    if (problem) {
      const error = new Error(
        `Refusing update ${String(info?.version ?? '(unknown)')}: ${problem}`,
      ) as Error & { code?: string };
      error.code = 'ERR_UPDATER_INVALID_SIGNATURE';
      return Promise.reject(error);
    }
    trusted = new Set(installerHashes(info));
    return download.call(this, options);
  };
  // electron-updater calls this on every freshly downloaded installer before accepting it, and
  // deletes the file when it returns a reason. A cached installer is accepted only when its
  // sha512 matches the (now verified) manifest.
  updater.verifySignature = async (file) => {
    if (!trusted) return 'the update manifest was not verified';
    return trusted.has(await hashFile(file))
      ? null
      : 'the installer does not match the signed update manifest';
  };
  Object.defineProperty(updater, '__signedInstallers', { value: true });
  return true;
};
