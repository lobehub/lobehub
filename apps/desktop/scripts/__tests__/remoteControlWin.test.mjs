import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  buildRemoteControlWin,
  remoteControlBuildEnabled,
  remoteControlFileVersion,
} from '../remoteControlWin.mjs';

const KEY = 'ab'.repeat(32);
const SEED = 'cd'.repeat(32);

// A fake toolchain: CMake's build leaves the two files where the real one would.
const fakeRepo = () => {
  const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'rc-repo-'));
  const calls = [];
  const execute = vi.fn((file, args) => {
    calls.push([path.basename(file), ...args]);
    if (file === 'cmake' && args[0] === '--build') {
      const release = path.join(args[1], 'Release');
      mkdirSync(release, { recursive: true });
      writeFileSync(path.join(release, 'lobehub-remote-control.exe'), 'exe');
      writeFileSync(path.join(release, 'lobehub-remote-control.exe.sig'), 'sig');
    }
    if (path.basename(file) === 'rc_sign.exe' && args[0] === 'sign') {
      expect(readFileSync(args[2], 'utf8')).toBe(SEED);
    }
  });
  return { calls, execute, outDir: path.join(repoRoot, 'out'), repoRoot };
};

describe('remoteControlFileVersion', () => {
  it('ranks a release above its prereleases', () => {
    expect(remoteControlFileVersion('2.3.13')).toBe('2.3.13.65535');
    expect(remoteControlFileVersion('2.3.13-canary.5')).toBe('2.3.13.5');
    expect(remoteControlFileVersion('2.4.0-beta.12')).toBe('2.4.0.12');
    expect(remoteControlFileVersion('2.4.0-nightly.202612300')).toBe('2.4.0.65534');
  });

  it('refuses what is not a version', () => {
    expect(() => remoteControlFileVersion('canary')).toThrow();
  });
});

describe('remoteControlBuildEnabled', () => {
  it('builds on Windows unless turned off', () => {
    expect(remoteControlBuildEnabled({}, 'win32')).toBe(true);
    expect(remoteControlBuildEnabled({ LOBEHUB_RC_BUILD: '0' }, 'win32')).toBe(false);
    expect(remoteControlBuildEnabled({}, 'darwin')).toBe(false);
  });
});

describe('buildRemoteControlWin', () => {
  it('builds with a development key when no key pair is given', async () => {
    const repo = fakeRepo();
    await buildRemoteControlWin({ ...repo, env: {}, version: '2.3.13-canary.5' });

    const configure = repo.calls.find(([file, first]) => file === 'cmake' && first === '-S');
    expect(configure).toContain('-DLOBEHUB_RC_TESTS=OFF');
    expect(configure).toContain('-DRC_VERSION=2.3.13.5');
    expect(configure).toContain('-DLOBEHUB_RC_PUBLIC_KEY=');
    expect(repo.calls.some(([file]) => file === 'rc_sign.exe')).toBe(false);
    expect(existsSync(path.join(repo.outDir, 'lobehub-remote-control.exe'))).toBe(true);
    expect(existsSync(path.join(repo.outDir, 'lobehub-remote-control.exe.sig'))).toBe(true);
  });

  it('builds the public key in, signs with the private one and checks the signature', async () => {
    const repo = fakeRepo();
    await buildRemoteControlWin({
      ...repo,
      env: { LOBEHUB_RC_PUBLIC_KEY: KEY, LOBEHUB_RC_SIGNING_KEY: SEED },
      version: '2.3.13',
    });

    expect(repo.calls.find(([file, first]) => file === 'cmake' && first === '-S')).toContain(
      `-DLOBEHUB_RC_PUBLIC_KEY=${KEY}`,
    );
    const signer = repo.calls.filter(([file]) => file === 'rc_sign.exe').map(([, verb]) => verb);
    expect(signer).toEqual(['sign', 'verify']);
  });

  it('fails the build when the signature does not check out', async () => {
    const repo = fakeRepo();
    const execute = vi.fn((file, args) => {
      if (path.basename(file) === 'rc_sign.exe' && args[0] === 'verify') throw new Error('bad');
      return repo.execute(file, args);
    });

    await expect(
      buildRemoteControlWin({
        ...repo,
        env: { LOBEHUB_RC_PUBLIC_KEY: KEY, LOBEHUB_RC_SIGNING_KEY: SEED },
        execute,
        version: '2.3.13',
      }),
    ).rejects.toThrow('bad');
  });

  it('refuses to build a release without the key pair', async () => {
    const repo = fakeRepo();
    await expect(
      buildRemoteControlWin({ ...repo, env: { LOBEHUB_RC_REQUIRE_KEYS: '1' }, version: '2.3.13' }),
    ).rejects.toThrow('required for a release build');
    expect(repo.execute).not.toHaveBeenCalled();
  });

  it('refuses half a key pair', async () => {
    const repo = fakeRepo();
    await expect(
      buildRemoteControlWin({ ...repo, env: { LOBEHUB_RC_SIGNING_KEY: SEED }, version: '2.3.13' }),
    ).rejects.toThrow('LOBEHUB_RC_PUBLIC_KEY');
    expect(repo.execute).not.toHaveBeenCalled();
  });
});
