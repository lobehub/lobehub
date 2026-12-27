import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * The native streaming apps (apps/stream-mac) inside LobeHub.app/Contents/Helpers: the helper the app
 * starts and the viewer it opens other Macs in. Built only when LOBEHUB_NATIVE_STREAM_BUNDLE=1 until
 * native streaming is on by default: it needs Xcode and a static libdatachannel on the build machine.
 */
export const STREAM_MAC_APPS = ['LobeHub Stream.app', 'LobeHub Remote.app'];

export const streamMacBundleEnabled = (env = process.env, platform = process.platform) =>
  platform === 'darwin' && env.LOBEHUB_NATIVE_STREAM_BUNDLE === '1';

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
