import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Windows remote control (LobeHub Cloud's native/remote-control-win): lobehub-remote-control.exe and its Ed25519
 * signature (.sig), shipped in resources/remote-control. The service installs it from there and
 * takes newer signed copies of the publisher from there too.
 *
 * Release builds pass the key pair: LOBEHUB_RC_PUBLIC_KEY (built into the program, which then
 * accepts only publisher copies signed with it) and LOBEHUB_RC_SIGNING_KEY (the private key, hex).
 * Without them the build makes a development key of its own and signs with that, except where
 * LOBEHUB_RC_REQUIRE_KEYS=1 (the release workflows): a release signed with a key of its own would
 * be the only one its users' service ever accepts.
 */
export const REMOTE_CONTROL_FILES = [
  'lobehub-remote-control.exe',
  'lobehub-remote-control.exe.sig',
];

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

/**
 * The program's sources: LOBEHUB_RC_SOURCE, else LobeHub Cloud's native/remote-control-win beside
 * this checkout (where the desktop CI's Cloud overlay copies it, and where Cloud's lobehub submodule
 * finds it).
 */
export const remoteControlSource = (repoRoot = REPO_ROOT, env = process.env) =>
  env.LOBEHUB_RC_SOURCE || path.join(repoRoot, '..', 'native', 'remote-control-win');

/**
 * Built on Windows unless LOBEHUB_RC_BUILD=0 (a quick local package without the C++ toolchain), from
 * LobeHub Cloud's sources. Without them the package ships no remote control, unless the build
 * overlaid Cloud (CLOUD_DESKTOP=1): then the sources are missing by mistake and the build fails.
 */
export const remoteControlBuildEnabled = (
  env = process.env,
  platform = process.platform,
  { exists = existsSync, repoRoot = REPO_ROOT } = {},
) => {
  if (platform !== 'win32' || env.LOBEHUB_RC_BUILD === '0') return false;
  if (exists(path.join(remoteControlSource(repoRoot, env), 'CMakeLists.txt'))) return true;
  if (env.CLOUD_DESKTOP === '1')
    throw new Error(
      'LobeHub Cloud is overlaid but its Windows remote control (native/remote-control-win) is missing',
    );
  return false;
};

/**
 * The program's four-part file version, which the service compares to decide whether LobeHub's copy
 * is newer: a release ranks above its prereleases (2.3.13 → 2.3.13.65535, 2.3.13-canary.5 →
 * 2.3.13.5).
 */
export const remoteControlFileVersion = (version) => {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[\dA-Za-z]+\.?(\d+)?)?/.exec(version);
  if (!match) throw new Error(`Not a version: ${version}`);
  const [, major, minor, patch, pre] = match;
  const prerelease = version.includes('-');
  const fourth = prerelease ? Math.min(Number(pre ?? 0), 65_534) : 65_535;
  return [major, minor, patch, fourth].join('.');
};

const keyPair = (env) => {
  const publicKey = env.LOBEHUB_RC_PUBLIC_KEY?.trim();
  const signingKey = env.LOBEHUB_RC_SIGNING_KEY?.trim();
  if (!publicKey && !signingKey) {
    if (env.LOBEHUB_RC_REQUIRE_KEYS === '1')
      throw new Error(
        'LOBEHUB_RC_PUBLIC_KEY and LOBEHUB_RC_SIGNING_KEY are required for a release build',
      );
    return undefined;
  }
  if (!/^[\da-f]{64}$/i.test(publicKey ?? ''))
    throw new Error('LOBEHUB_RC_PUBLIC_KEY must be the 32-byte Ed25519 public key in hex');
  if (!/^[\da-f]{64}([\da-f]{64})?$/i.test(signingKey ?? ''))
    throw new Error('LOBEHUB_RC_SIGNING_KEY must be the 32-byte Ed25519 seed in hex');
  return { publicKey, signingKey };
};

/**
 * Builds the program into `outDir` (exe and .sig): the native dependencies, CMake without the
 * tests, then the release signature, checked against the public key the program carries. Any
 * failure throws: a release must not ship a program its own service would refuse.
 */
export const buildRemoteControlWin = async ({
  env = process.env,
  execute = execFileSync,
  outDir,
  repoRoot,
  version,
}) => {
  const source = remoteControlSource(repoRoot, env);
  const build = path.join(source, 'build-package');
  const keys = keyPair(env);
  const run = (file, args) => execute(file, args, { cwd: source, stdio: 'inherit' });

  run('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(source, 'scripts', 'build-deps.ps1'),
    '-LobehubRoot',
    repoRoot,
  ]);
  run('cmake', [
    '-S',
    source,
    '-B',
    build,
    '-A',
    'x64',
    '-DLOBEHUB_RC_TESTS=OFF',
    `-DRC_VERSION=${remoteControlFileVersion(version)}`,
    `-DLOBEHUB_RC_PUBLIC_KEY=${keys?.publicKey ?? ''}`,
    `-DLOBEHUB_ROOT=${repoRoot}`,
  ]);
  run('cmake', [
    '--build',
    build,
    '--config',
    'Release',
    '--target',
    'lobehub_remote_control',
    'rc_sign',
  ]);

  const release = path.join(build, 'Release');
  const program = path.join(release, REMOTE_CONTROL_FILES[0]);
  const signer = path.join(release, 'rc_sign.exe');
  if (keys) {
    const keyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobehub-rc-key-'));
    const keyFile = path.join(keyDir, 'signing-key.hex');
    try {
      await fs.writeFile(keyFile, keys.signingKey, { mode: 0o600 });
      run(signer, ['sign', program, keyFile]);
    } finally {
      await fs.rm(keyDir, { force: true, recursive: true });
    }
    // The signature must check out against the key the program was built with.
    run(signer, ['verify', program, keys.publicKey]);
  }

  await fs.mkdir(outDir, { recursive: true });
  for (const name of REMOTE_CONTROL_FILES) {
    await fs.copyFile(path.join(release, name), path.join(outDir, name));
  }
};
