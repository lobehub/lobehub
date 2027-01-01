import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildFirstPartyNativeAddons,
  discoverFirstPartyNativeAddons,
} from '../../native-deps.config.mjs';

const tempDirs = [];

const makeScope = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-deps-'));
  tempDirs.push(dir);
  return dir;
};

const writeAddon = (scopeDir, entry, packageJson, { bindingGyp = true } = {}) => {
  const packageDir = path.join(scopeDir, entry);
  fs.mkdirSync(packageDir, { recursive: true });
  if (bindingGyp) fs.writeFileSync(path.join(packageDir, 'binding.gyp'), '{}');
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify(packageJson));
  return packageDir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { force: true, recursive: true });
});

describe('native-deps config', () => {
  it('discovers addons with a binding.gyp for the target platform', () => {
    const scopeDir = makeScope();
    const winDir = writeAddon(scopeDir, 'electron-win-stream', {
      lobechat: { nativeAddonPlatforms: ['win32'] },
      name: '@lobechat/electron-win-stream',
      scripts: { 'build:native': 'node scripts/build-native.mjs' },
    });
    writeAddon(scopeDir, 'electron-mac-only', {
      lobechat: { nativeAddonPlatforms: ['darwin'] },
      name: '@lobechat/electron-mac-only',
      scripts: { 'build:native': 'node scripts/build-native.mjs' },
    });
    writeAddon(scopeDir, 'plain-dep', { name: '@lobechat/plain-dep' }, { bindingGyp: false });

    expect(discoverFirstPartyNativeAddons({ scopeDir, targetPlatform: 'win32' })).toEqual([
      {
        buildScript: 'node scripts/build-native.mjs',
        name: '@lobechat/electron-win-stream',
        packageDir: fs.realpathSync(winDir),
      },
    ]);
  });

  it('runs the addon build:native script directly instead of a pnpm filter', () => {
    const execute = vi.fn();
    buildFirstPartyNativeAddons(
      [
        {
          buildScript: 'node scripts/build-native.mjs',
          name: '@lobechat/electron-win-stream',
          packageDir: '/repo/packages/electron-win-stream',
        },
        {
          name: '@lobechat/electron-no-script',
          packageDir: '/repo/packages/electron-no-script',
        },
      ],
      execute,
    );

    expect(execute).toHaveBeenCalledTimes(1);
    const [command, options] = execute.mock.calls[0];
    expect(command).toBe('node scripts/build-native.mjs');
    expect(command).not.toContain('pnpm');
    expect(options).toEqual({ cwd: '/repo/packages/electron-win-stream', stdio: 'inherit' });
  });
});
