/**
 * Signs the Windows electron-updater manifests (latest.yml / canary.yml / beta.yml …) in
 * `release/` with the desktop release Ed25519 key, so the app only installs installers that
 * came out of this pipeline.
 *
 * The signed payload is defined once, in apps/desktop/shell/rescue/installerSignature.js, which
 * is also what the shell verifies with; the Core keeps a typed mirror of it.
 *
 * Usage: RENDERER_OTA_PRIVATE_KEY=<pem> bun run scripts/electronWorkflow/signWindowsUpdateManifests.js [releaseDir | manifest.yml ...]
 *
 * Pass a manifest file to sign one that was published before this signing step existed, e.g.
 * an older release's `latest.yml` that is about to be republished to roll a channel back. The
 * app rejects unsigned manifests, so a rolled-back manifest has to go through this first.
 */
import { sign } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import YAML from 'yaml';

const require = createRequire(import.meta.url);
const { canonicalJson } = require('../../apps/desktop/shell/core-loader.js');
const {
  SIGNATURE_FIELD,
  installerPayload,
} = require('../../apps/desktop/shell/rescue/installerSignature.js');

const isWindowsManifest = (info) =>
  Array.isArray(info?.files) && info.files.some((file) => /\.exe$/i.test(String(file?.url)));

const signManifestFile = (file, privateKeyPem) => {
  const doc = YAML.parseDocument(fs.readFileSync(file, 'utf8'));
  if (doc.errors.length > 0) throw new Error(`${file}: ${doc.errors[0].message}`);
  const info = doc.toJS();
  if (!isWindowsManifest(info)) return false;

  const payload = installerPayload(info);
  if (typeof payload.version !== 'string' || payload.sha512.some((h) => typeof h !== 'string')) {
    throw new Error(`${path.basename(file)}: missing version or sha512`);
  }
  const signature = sign(null, Buffer.from(canonicalJson(payload)), privateKeyPem).toString(
    'base64',
  );
  doc.set(SIGNATURE_FIELD, signature);
  fs.writeFileSync(file, doc.toString());
  return true;
};

/** Signs every Windows manifest in `releaseDir`; returns the signed file names. */
export function signWindowsUpdateManifests(releaseDir, privateKeyPem) {
  const signed = [];
  for (const name of fs.readdirSync(releaseDir).sort()) {
    if (!name.endsWith('.yml')) continue;
    if (signManifestFile(path.join(releaseDir, name), privateKeyPem)) signed.push(name);
  }
  return signed;
}

/**
 * Signs each target, which is either a release directory or a single manifest file. A file that
 * is named explicitly must be a Windows manifest. Returns the signed file paths.
 */
export function signWindowsUpdateTargets(targets, privateKeyPem) {
  const signed = [];
  for (const target of targets) {
    if (fs.statSync(target).isDirectory()) {
      for (const name of signWindowsUpdateManifests(target, privateKeyPem)) {
        signed.push(path.join(target, name));
      }
    } else if (signManifestFile(target, privateKeyPem)) {
      signed.push(target);
    } else {
      throw new Error(`${target}: not a Windows update manifest (no .exe in files)`);
    }
  }
  return signed;
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) {
  const args = process.argv.slice(2);
  const targets = (args.length > 0 ? args : ['release']).map((target) => path.resolve(target));
  const privateKeyPem = process.env.RENDERER_OTA_PRIVATE_KEY;
  if (!privateKeyPem) {
    console.error('❌ RENDERER_OTA_PRIVATE_KEY is required to sign Windows update manifests');
    process.exit(1);
  }
  const signed = signWindowsUpdateTargets(targets, privateKeyPem);
  if (signed.length === 0) {
    console.log('ℹ️  No Windows update manifest found, nothing to sign');
  } else {
    for (const file of signed) console.log(`✅ Signed ${path.relative(process.cwd(), file)}`);
  }
}
