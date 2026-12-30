/**
 * Build the desktop `cli` OTA release from a built CLI (apps/cli/dist/index.js):
 *
 *   <out>/cli/objects/<sha256>.zst            content-addressed, zstd, shared by every channel
 *   <out>/<channel>/cli/host-<n>/latest.json   signed manifest a desktop with host API n polls
 *   <out>/<channel>/cli/versions/<v>.json      the same manifest, kept per version
 *
 * The version dir a desktop installs mirrors what the app bundles under `cli/`: the single-file
 * bundle and a package.json the bundle reads its version from. Only Node built-ins are used so
 * the CLI release job can run it without installing the desktop workspace.
 */
import { createHash, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants, zstdCompressSync } from 'node:zlib';

export const CHANNELS = ['stable', 'beta', 'canary', 'nightly'];
/**
 * The desktop channels that follow each CLI npm dist-tag. Every CLI release is `latest` for now,
 * so all channels take it. Once the CLI has more tags, move a channel to its tag here: each
 * channel reads its own feed, so shipped desktops need no change.
 */
export const CHANNELS_BY_TAG = { latest: CHANNELS };
/** The newest desktop host API. Must match `CLI_HOST_API` in the desktop's cliOta/manifest.ts. */
export const HOST_API = 1;
/**
 * The oldest host API this CLI runs on. Raise it when the CLI starts relying on something only a
 * newer desktop provides: the feeds of older hosts then stay on the last release they can run.
 */
export const DEFAULT_MIN_HOST_API = 1;
const SEMVER = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/;

/** Must match `canonicalJson` in apps/desktop/src/common/signedJson.ts. */
export const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

/** `>=22.15` → `22.15.0`; the floor of the CLI's `engines.node`. */
export const minNodeOf = (range) => {
  const match = /^>=\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(String(range ?? '').trim());
  if (!match) throw new Error(`Unsupported engines.node range: ${range}`);
  return `${match[1]}.${match[2] ?? 0}.${match[3] ?? 0}`;
};

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

export function buildCliOta({
  tag = 'latest',
  channels = CHANNELS_BY_TAG[tag],
  cliDir,
  hostApi = HOST_API,
  minHostApi = DEFAULT_MIN_HOST_API,
  objectsBaseUrl,
  out,
  privateKeyPem,
  rollout = 1,
}) {
  if (!privateKeyPem) throw new Error('buildCliOta: a signing key is required');
  if (!(objectsBaseUrl ?? '').startsWith('https://'))
    throw new Error('buildCliOta: --objects-base-url must be https');
  if (!(rollout >= 0 && rollout <= 1)) throw new Error('buildCliOta: rollout must be in [0, 1]');
  if (!(Number.isInteger(minHostApi) && minHostApi >= 1 && minHostApi <= hostApi))
    throw new Error(`buildCliOta: minHostApi must be an integer in [1, ${hostApi}]`);
  if (!channels) throw new Error(`buildCliOta: no desktop channel follows the CLI tag "${tag}"`);
  const unknown = channels.filter((channel) => !CHANNELS.includes(channel));
  if (unknown.length || !channels.length)
    throw new Error(`buildCliOta: invalid channels: ${channels.join(',')}`);

  const pkg = JSON.parse(readFileSync(path.join(cliDir, 'package.json'), 'utf8'));
  if (!SEMVER.test(pkg.version)) throw new Error(`buildCliOta: invalid version ${pkg.version}`);
  const files = {
    'dist/index.js': readFileSync(path.join(cliDir, 'dist/index.js')),
    'package.json': Buffer.from(
      JSON.stringify({ name: pkg.name, type: 'module', version: pkg.version }),
    ),
  };

  const objectsDir = path.join(out, 'cli', 'objects');
  mkdirSync(objectsDir, { recursive: true });
  const tree = Object.entries(files).map(([filePath, content]) => {
    const hash = sha256(content);
    writeFileSync(
      path.join(objectsDir, `${hash}.zst`),
      zstdCompressSync(content, { params: { [constants.ZSTD_c_compressionLevel]: 19 } }),
    );
    return { path: filePath, sha256: hash, size: content.length };
  });

  const manifests = {};
  for (const channel of channels) {
    const unsigned = {
      channel,
      minHostApi,
      minNode: minNodeOf(pkg.engines?.node),
      objectsBaseUrl: objectsBaseUrl.replace(/\/$/, ''),
      rollout,
      schemaVersion: 1,
      tree,
      version: pkg.version,
    };
    const manifest = {
      ...unsigned,
      signature: sign(null, Buffer.from(canonicalJson(unsigned)), privateKeyPem).toString('base64'),
    };
    const feedDir = path.join(out, channel, 'cli');
    mkdirSync(path.join(feedDir, 'versions'), { recursive: true });
    const json = JSON.stringify(manifest, null, 2);
    for (let host = minHostApi; host <= hostApi; host++) {
      mkdirSync(path.join(feedDir, `host-${host}`), { recursive: true });
      writeFileSync(path.join(feedDir, `host-${host}`, 'latest.json'), json);
    }
    writeFileSync(path.join(feedDir, 'versions', `${pkg.version}.json`), json);
    manifests[channel] = manifest;
  }
  return { manifests, version: pkg.version };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name) =>
    process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
  const { version } = buildCliOta({
    channels: arg('channels')?.split(',').filter(Boolean),
    cliDir: path.resolve(arg('cli-dir') ?? '../cli'),
    minHostApi: arg('min-host-api') ? Number(arg('min-host-api')) : undefined,
    objectsBaseUrl: arg('objects-base-url'),
    out: path.resolve(arg('out') ?? 'release/cli-ota'),
    privateKeyPem: process.env.RENDERER_OTA_PRIVATE_KEY,
    rollout: arg('rollout') ? Number(arg('rollout')) : undefined,
    tag: arg('tag'),
  });
  console.log(`cli ota: ${version} built`);
}
