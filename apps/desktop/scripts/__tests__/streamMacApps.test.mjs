import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  assessNotarizedApp,
  buildStreamMacApps,
  embedStreamMacApps,
  findSigningIdentity,
  signStreamMacApps,
  STREAM_MAC_APPS,
  STREAM_MAC_SIGN_IGNORE,
  streamMacBundleEnabled,
  verifyStreamMacApps,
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

const HELPERS = '/out/LobeHub.app/Contents/Helpers';
const ELECTRON_ENTITLEMENTS = `<plist><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>`;
const HELPER_ENTITLEMENTS = `<plist><dict><key>com.apple.security.device.audio-input</key><true/></dict></plist>`;

/** codesign as the signed app shows it: `apps` maps a path to its flags, team and entitlements. */
const fakeCodesign = (apps) =>
  vi.fn((command, args) => {
    const target = args.at(-1);
    const app = apps[target];
    if (command === 'codesign' && args.includes('--entitlements') && args.includes('-')) {
      return { status: 0, stderr: '', stdout: app.entitlements ?? '' };
    }
    if (command === 'codesign' && args.includes('--display')) {
      return {
        status: 0,
        stderr: `Identifier=x\nCodeDirectory v=20500 size=1 flags=${app.flags} hashes=1+7 location=embedded\nTeamIdentifier=${app.team}\n`,
        stdout: '',
      };
    }
    return { status: 0, stderr: '', stdout: '' };
  });

describe('signing the native streaming apps', () => {
  it('keeps electron-builder off them so their own signature stays', () => {
    const ignore = new RegExp(STREAM_MAC_SIGN_IGNORE);
    expect(ignore.test(`${HELPERS}/LobeHub Stream.app/Contents/MacOS/lobehub-drop`)).toBe(true);
    expect(ignore.test(`${HELPERS}/LobeHub Remote.app`)).toBe(true);
    expect(ignore.test('/out/LobeHub.app/Contents/Frameworks/LobeHub Helper.app')).toBe(false);
  });

  it('finds the Developer ID identity in the signing keychain', () => {
    const execute = vi.fn(() => ({
      status: 0,
      stderr: '',
      stdout: `  1) AAAA1111 "Apple Development: Someone (X1)"
  2) BBBB2222 "Developer ID Application: LobeHub (TEAM123)"
     2 valid identities found`,
    }));
    expect(findSigningIdentity({ execute, keychain: '/tmp/k.keychain' })).toBe('BBBB2222');
    expect(execute).toHaveBeenCalledWith(
      'security',
      ['find-identity', '-v', '-p', 'codesigning', '/tmp/k.keychain'],
      expect.anything(),
    );
    expect(() =>
      findSigningIdentity({
        execute: () => ({ status: 0, stderr: '', stdout: '0 valid identities found' }),
      }),
    ).toThrow(/Developer ID Application/);
  });

  it('signs what each app carries first, then the app, with the hardened runtime and only its own entitlements', async () => {
    const dir = await tempDir();
    const helpers = path.join(dir, 'LobeHub.app', 'Contents', 'Helpers');
    for (const name of STREAM_MAC_APPS) await fakeApp(helpers, name);
    await fs.writeFile(
      path.join(helpers, 'LobeHub Stream.app', 'Contents', 'MacOS', 'lobehub-drop'),
      'drop',
      { mode: 0o755 },
    );
    const execute = vi.fn(() => ({ status: 0, stderr: '', stdout: '' }));
    signStreamMacApps({
      appPath: path.join(dir, 'LobeHub.app'),
      entitlementsDir: '/build',
      execute,
      identity: 'BBBB2222',
      keychain: '/tmp/k.keychain',
    });
    const signs = execute.mock.calls
      .filter(([command]) => command === 'codesign')
      .map(([, args]) => args);
    const base = [
      '--force',
      '--options',
      'runtime',
      '--timestamp',
      '--sign',
      'BBBB2222',
      '--keychain',
      '/tmp/k.keychain',
    ];
    const stream = path.join(helpers, 'LobeHub Stream.app');
    const remote = path.join(helpers, 'LobeHub Remote.app');
    expect(signs).toEqual([
      [...base, path.join(stream, 'Contents', 'MacOS', 'bin')],
      [...base, path.join(stream, 'Contents', 'MacOS', 'lobehub-drop')],
      [...base, '--entitlements', '/build/entitlements.stream-helper.plist', stream],
      [...base, path.join(remote, 'Contents', 'MacOS', 'bin')],
      [...base, remote],
    ]);
  });

  it("accepts them signed by the app's team with the hardened runtime and narrow entitlements", () => {
    const apps = {
      '/out/LobeHub.app': { flags: '0x10000(runtime)', team: 'TEAM123' },
      [`${HELPERS}/LobeHub Stream.app`]: {
        entitlements: HELPER_ENTITLEMENTS,
        flags: '0x10000(runtime)',
        team: 'TEAM123',
      },
      [`${HELPERS}/LobeHub Remote.app`]: {
        entitlements: '',
        flags: '0x10000(runtime)',
        team: 'TEAM123',
      },
    };
    expect(() =>
      verifyStreamMacApps({ appPath: '/out/LobeHub.app', execute: fakeCodesign(apps) }),
    ).not.toThrow();
  });

  it("refuses them without the hardened runtime, from another team, or with Electron's entitlements", () => {
    const good = { entitlements: '', flags: '0x10000(runtime)', team: 'TEAM123' };
    const check = (remote) => () =>
      verifyStreamMacApps({
        appPath: '/out/LobeHub.app',
        execute: fakeCodesign({
          '/out/LobeHub.app': { flags: '0x10000(runtime)', team: 'TEAM123' },
          [`${HELPERS}/LobeHub Stream.app`]: { ...good, entitlements: HELPER_ENTITLEMENTS },
          [`${HELPERS}/LobeHub Remote.app`]: remote,
        }),
      });
    expect(check({ ...good, flags: '0x0(none)' })).toThrow(/hardened runtime/);
    expect(check({ ...good, team: 'OTHER' })).toThrow(/team/);
    expect(check({ ...good, entitlements: ELECTRON_ENTITLEMENTS })).toThrow(/allow-jit/);
  });

  it('asks Gatekeeper about the notarized app and both apps inside it, and checks its ticket', () => {
    const execute = vi.fn(() => ({ status: 0, stderr: '', stdout: '' }));
    assessNotarizedApp({ appPath: '/out/LobeHub.app', execute });
    expect(execute.mock.calls.map(([command, args]) => [command, args.at(-1)])).toEqual([
      ['spctl', '/out/LobeHub.app'],
      ['spctl', `${HELPERS}/LobeHub Stream.app`],
      ['spctl', `${HELPERS}/LobeHub Remote.app`],
      ['xcrun', '/out/LobeHub.app'],
    ]);
    const rejected = vi.fn((command) => ({
      status: command === 'spctl' ? 3 : 0,
      stderr: 'rejected',
      stdout: '',
    }));
    expect(() => assessNotarizedApp({ appPath: '/out/LobeHub.app', execute: rejected })).toThrow(
      /rejected/,
    );
  });
});
