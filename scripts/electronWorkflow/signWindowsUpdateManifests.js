/**
 * Signs the Windows electron-updater manifests (latest.yml / canary.yml / beta.yml …) in
 * `release/` with the desktop release Ed25519 key, so the app only installs installers that
 * came out of this pipeline.
 *
 * The signed payload is defined once, in apps/desktop/shell/rescue/installerSignature.js, which
 * is also what the shell verifies with; the Core keeps a typed mirror of it.
 *
 * Usage: RENDERER_OTA_PRIVATE_KEY=<pem> bun run scripts/electronWorkflow/signWindowsUpdateManifests.js [releaseDir]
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

export function signWindowsUpdateManifests(releaseDir, privateKeyPem) {
  const signed = [];
  for (const name of fs.readdirSync(releaseDir).sort()) {
    if (!name.endsWith('.yml')) continue;
    const file = path.join(releaseDir, name);
    const doc = YAML.parseDocument(fs.readFileSync(file, 'utf8'));
    const info = doc.toJS();
    if (!isWindowsManifest(info)) continue;

    const payload = installerPayload(info);
    if (typeof payload.version !== 'string' || payload.sha512.some((h) => typeof h !== 'string')) {
      throw new Error(`${name}: missing version or sha512`);
    }
    const signature = sign(null, Buffer.from(canonicalJson(payload)), privateKeyPem).toString(
      'base64',
    );
    doc.set(SIGNATURE_FIELD, signature);
    fs.writeFileSync(file, doc.toString());
    signed.push(name);
  }
  return signed;
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) {
  const releaseDir = path.resolve(process.argv[2] ?? 'release');
  const privateKeyPem = process.env.RENDERER_OTA_PRIVATE_KEY;
  if (!privateKeyPem) {
    console.error('❌ RENDERER_OTA_PRIVATE_KEY is required to sign Windows update manifests');
    process.exit(1);
  }
  const signed = signWindowsUpdateManifests(releaseDir, privateKeyPem);
  if (signed.length === 0) {
    console.log('ℹ️  No Windows update manifest found, nothing to sign');
  } else {
    for (const name of signed) console.log(`✅ Signed ${name}`);
  }
}
