const { createHash } = require('node:crypto');
const fs = require('node:fs');

const { verifyManifestSignature } = require('../core-loader');

// Release CI signs the Windows update manifest (latest.yml / canary.yml) with the same Ed25519
// key that signs Core OTA manifests and stores the signature in this field, so a download can be
// tied to a LobeHub release.
const SIGNATURE_FIELD = 'lobehubSignature';
const PAYLOAD_KIND = 'desktop-installer';

const installerHashes = (info) =>
  (Array.isArray(info?.files) && info.files.length > 0 ? info.files : [info ?? {}]).map(
    (file) => file.sha512,
  );

/** The exact object release CI signs; keep in sync with src/main/modules/updater/installerSignature.ts. */
const installerPayload = (info) => ({
  kind: PAYLOAD_KIND,
  sha512: installerHashes(info),
  version: info?.version,
});

const verifyInstallerInfo = (info, publicKey) => {
  const signature = info?.[SIGNATURE_FIELD];
  if (typeof signature !== 'string' || !signature) return 'the update manifest is not signed';
  const hashes = installerHashes(info);
  if (typeof info.version !== 'string' || hashes.some((hash) => typeof hash !== 'string')) {
    return 'the update manifest is malformed';
  }
  return verifyManifestSignature({ ...installerPayload(info), signature }, publicKey)
    ? null
    : 'the update manifest signature is invalid';
};

const hashFile = (file) =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha512');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('base64')));
  });

const readShellPublicKey = () => {
  try {
    return require('../abi.json').publicKey || '';
  } catch {
    // abi.json is generated at package time; an unpackaged checkout has none.
    return '';
  }
};

/**
 * Makes an electron-updater NsisUpdater refuse installers that release CI did not sign.
 * Builds without a release key (local and PR builds) keep the unsigned behaviour.
 */
const requireSignedInstallers = (updater, { platform = process.platform, publicKey } = {}) => {
  if (platform !== 'win32' || !publicKey) return false;
  if (updater.__signedInstallers) return true;
  if (
    typeof updater.doDownloadUpdate !== 'function' ||
    typeof updater.verifySignature !== 'function'
  )
    throw new Error('This updater cannot verify installer signatures');

  const download = updater.doDownloadUpdate;
  let trusted;
  // Web installers download a second package that the signed manifest does not cover.
  updater.disableWebInstaller = true;
  updater.doDownloadUpdate = function (options) {
    trusted = undefined;
    const info = options?.updateInfoAndProvider?.info;
    const problem = verifyInstallerInfo(info, publicKey);
    if (problem) {
      const error = new Error(`Refusing update ${info?.version ?? '(unknown)'}: ${problem}`);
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

module.exports = {
  SIGNATURE_FIELD,
  installerPayload,
  readShellPublicKey,
  requireSignedInstallers,
  verifyInstallerInfo,
};
