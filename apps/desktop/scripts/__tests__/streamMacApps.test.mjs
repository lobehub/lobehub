import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildStreamMacApps,
  embedStreamMacApps,
  STREAM_MAC_APPS,
  streamMacBundleEnabled,
} from '../streamMacApps.mjs';

const dirs = [];
const tempDir = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stream-mac-apps-'));
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { force: true, recursive: true })));
});

const fakeApp = async (dir, name) => {
  const contents = path.join(dir, name, 'Contents');
  await fs.mkdir(path.join(contents, 'MacOS'), { recursive: true });
  await fs.writeFile(path.join(contents, 'Info.plist'), '<plist/>');
  await fs.writeFile(path.join(contents, 'MacOS', 'bin'), 'binary', { mode: 0o755 });
};

describe('streamMacApps', () => {
  it('is bundled on macOS when the repo says so, or a local build sets the switch', () => {
    expect(streamMacBundleEnabled({ LOBEHUB_NATIVE_STREAM_BUNDLE: '1' }, 'darwin', false)).toBe(
      true,
    );
    expect(streamMacBundleEnabled({}, 'darwin', false)).toBe(false);
    expect(streamMacBundleEnabled({}, 'darwin', true)).toBe(true);
    expect(streamMacBundleEnabled({ LOBEHUB_NATIVE_STREAM_BUNDLE: '1' }, 'win32', true)).toBe(
      false,
    );
  });

  it('builds both apps with the app id as bundle prefix and the app version', () => {
    const execute = vi.fn();
    buildStreamMacApps({
      appId: 'com.lobehub.lobehub-desktop-beta',
      execute,
      outDir: '/out',
      repoRoot: '/repo',
      version: '2.5.0',
    });
    expect(execute).toHaveBeenCalledWith(
      'bash',
      [
        '/repo/apps/stream-mac/scripts/package-apps.sh',
        '/out',
        '--version',
        '2.5.0',
        '--bundle-prefix',
        'com.lobehub.lobehub-desktop-beta',
      ],
      { stdio: 'inherit' },
    );
  });

  it('puts both apps in Contents/Helpers, replacing an older copy and keeping them executable', async () => {
    const built = await tempDir();
    for (const name of STREAM_MAC_APPS) await fakeApp(built, name);
    const app = path.join(await tempDir(), 'LobeHub.app');
    await fs.mkdir(path.join(app, 'Contents', 'Helpers', 'LobeHub Stream.app', 'stale'), {
      recursive: true,
    });

    const placed = await embedStreamMacApps({ appPath: app, builtDir: built });

    expect(placed.map((p) => path.relative(app, p))).toEqual([
      'Contents/Helpers/LobeHub Stream.app',
      'Contents/Helpers/LobeHub Remote.app',
    ]);
    await expect(
      fs.access(path.join(app, 'Contents/Helpers/LobeHub Stream.app/stale')),
    ).rejects.toThrow();
    const stat = await fs.stat(
      path.join(app, 'Contents/Helpers/LobeHub Remote.app/Contents/MacOS/bin'),
    );
    expect(stat.mode & 0o111).not.toBe(0);
  });

  it('fails the build when an app was not built', async () => {
    const built = await tempDir();
    await fakeApp(built, 'LobeHub Stream.app');
    const app = path.join(await tempDir(), 'LobeHub.app');
    await expect(embedStreamMacApps({ appPath: app, builtDir: built })).rejects.toThrow();
  });
});
