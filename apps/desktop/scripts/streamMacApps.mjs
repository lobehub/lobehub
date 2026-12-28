import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The native streaming apps (apps/stream-mac) inside LobeHub.app/Contents/Helpers: the helper the app
 * starts and the viewer it opens other Macs in. Released builds carry them once
 * apps/desktop/stream-mac.config.json says `"bundled": true` (it needs Xcode and a static
 * libdatachannel on the build machine); that file also puts their sources into the shell ABI, so a
 * core cannot reach a shell whose helper it does not match. LOBEHUB_NATIVE_STREAM_BUNDLE=1 builds them
 * into a local package without changing the ABI.
 */
export const STREAM_MAC_APPS = ['LobeHub Stream.app', 'LobeHub Remote.app'];

const configBundled = () => {
  try {
    const file = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../stream-mac.config.json',
    );
    return JSON.parse(readFileSync(file, 'utf8')).bundled === true;
  } catch {
    return false;
  }
};

export const streamMacBundleEnabled = (
  env = process.env,
  platform = process.platform,
  bundled = configBundled(),
) => platform === 'darwin' && (bundled || env.LOBEHUB_NATIVE_STREAM_BUNDLE === '1');

/** Builds both apps into `outDir`, signed ad hoc; the app's own signing re-signs them. */
export const buildStreamMacApps = ({
  appId,
  outDir,
  repoRoot,
  version,
  execute = execFileSync,
}) => {
  execute(
    'bash',
    [
      path.join(repoRoot, 'apps/stream-mac/scripts/package-apps.sh'),
      outDir,
      '--version',
      version,
      '--bundle-prefix',
      appId,
    ],
    { stdio: 'inherit' },
  );
};

/** Copies the built apps into `<app>/Contents/Helpers`; resolves the paths it placed. */
export const embedStreamMacApps = async ({ appPath, builtDir }) => {
  const helpers = path.join(appPath, 'Contents', 'Helpers');
  await fs.mkdir(helpers, { recursive: true });
  const placed = [];
  for (const name of STREAM_MAC_APPS) {
    const from = path.join(builtDir, name);
    await fs.access(path.join(from, 'Contents', 'Info.plist'));
    const to = path.join(helpers, name);
    await fs.rm(to, { force: true, recursive: true });
    await fs.cp(from, to, { recursive: true, verbatimSymlinks: true });
    placed.push(to);
  }
  return placed;
};

/**
 * electron-builder `mac.signIgnore`: a release build signs both apps itself (signStreamMacApps), so
 * they keep their own entitlements instead of the Electron helpers' (JIT, unsigned memory, DYLD
 * variables), which a process holding Screen Recording and Accessibility should not have.
 */
export const STREAM_MAC_SIGN_IGNORE = '/Contents/Helpers/LobeHub (Stream|Remote)\\.app(/|$)';

/** What each app is signed with besides the hardened runtime (build/), none for the viewer. */
const ENTITLEMENTS = {
  'LobeHub Remote.app': null,
  'LobeHub Stream.app': 'entitlements.stream-helper.plist',
};
/** Entitlements neither app may carry. */
const FORBIDDEN = [
  'com.apple.security.cs.allow-jit',
  'com.apple.security.cs.allow-unsigned-executable-memory',
  'com.apple.security.cs.allow-dyld-environment-variables',
  'com.apple.security.cs.disable-library-validation',
  'com.apple.security.device.camera',
];

const run = (execute, command, args) => {
  const result = execute(command, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed: ${result.stderr || result.error || result.status}`,
    );
  }
  return result;
};

/** The Developer ID Application identity (its hash) in `keychain`, or the default keychains. */
export const findSigningIdentity = ({ execute = spawnSync, keychain } = {}) => {
  const { stdout } = run(execute, 'security', [
    'find-identity',
    '-v',
    '-p',
    'codesigning',
    ...(keychain ? [keychain] : []),
  ]);
  const hash = /^\s*\d+\)\s+([\dA-F]+)\s+"Developer ID Application:/m.exec(stdout)?.[1];
  if (!hash)
    throw new Error(
      'No "Developer ID Application" identity to sign the native streaming apps with',
    );
  return hash;
};

/**
 * Signs both apps inside `appPath` (after embedStreamMacApps, before electron-builder signs the app):
 * the executables each carries first, then the app, all with the hardened runtime and a timestamp.
 */
export const signStreamMacApps = ({
  appPath,
  entitlementsDir,
  execute = spawnSync,
  identity,
  keychain,
}) => {
  const base = [
    '--force',
    '--options',
    'runtime',
    '--timestamp',
    '--sign',
    identity,
    ...(keychain ? ['--keychain', keychain] : []),
  ];
  for (const name of STREAM_MAC_APPS) {
    const app = path.join(appPath, 'Contents', 'Helpers', name);
    const macOS = path.join(app, 'Contents', 'MacOS');
    for (const file of readdirSync(macOS).sort())
      run(execute, 'codesign', [...base, path.join(macOS, file)]);
    const entitlements = ENTITLEMENTS[name];
    run(execute, 'codesign', [
      ...base,
      ...(entitlements ? ['--entitlements', path.join(entitlementsDir, entitlements)] : []),
      app,
    ]);
  }
};

const signature = (execute, target) => {
  const details = run(execute, 'codesign', ['--display', '--verbose=2', target]).stderr || '';
  return {
    flags: /flags=(\S+)/.exec(details)?.[1] ?? '',
    team: /^TeamIdentifier=(.+)$/m.exec(details)?.[1]?.trim(),
  };
};

/**
 * Checks the signed app's native streaming apps: valid, by the app's team, with the hardened
 * runtime (notarization needs it) and none of the Electron helpers' entitlements.
 */
export const verifyStreamMacApps = ({ appPath, execute = spawnSync }) => {
  const { team } = signature(execute, appPath);
  for (const name of STREAM_MAC_APPS) {
    const app = path.join(appPath, 'Contents', 'Helpers', name);
    run(execute, 'codesign', ['--verify', '--strict', '--deep', '--verbose=2', app]);
    const own = signature(execute, app);
    if (!own.flags.includes('runtime'))
      throw new Error(`${name} is not signed with the hardened runtime (${own.flags})`);
    if (!team || own.team !== team)
      throw new Error(`${name} is signed by team ${own.team}, the app by ${team}`);
    const { stdout } = run(execute, 'codesign', ['-d', '--entitlements', '-', '--xml', app]);
    const broad = FORBIDDEN.filter((key) => stdout.includes(key));
    if (broad.length > 0) throw new Error(`${name} carries ${broad.join(', ')}`);
  }
};

/**
 * After notarizing: Gatekeeper accepts the app and both apps inside it as a download would be
 * opened, and the app carries its ticket.
 */
export const assessNotarizedApp = ({ appPath, execute = spawnSync }) => {
  for (const target of [
    appPath,
    ...STREAM_MAC_APPS.map((name) => path.join(appPath, 'Contents', 'Helpers', name)),
  ]) {
    run(execute, 'spctl', ['--assess', '--type', 'execute', '-vv', target]);
  }
  run(execute, 'xcrun', ['stapler', 'validate', appPath]);
};
