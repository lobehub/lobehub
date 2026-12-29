import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CONNECT_RETRYABLE_EXIT_CODE } from '../service/connect';
import {
  activateManagedCliOverlay,
  buildManagedOverlayConfig,
  MANAGED_CLI_REEXEC_ENV,
  ManagedCliAutoUpdater,
  managedCliBinDir,
  managedCliEntryPath,
  managedCliPointerPath,
  managedCliVersionsDir,
  maybeExecManagedCliOverlay,
  prependPathDir,
  readManagedCliPointer,
} from './managedCli';
import { WorkQueue } from './workQueue';

let home: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'managed-cli-test-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(home, { force: true, recursive: true });
});

const writeFakeEntry = async (version: string, scriptBody?: string) => {
  const entry = managedCliEntryPath(version);
  await mkdir(path.dirname(entry), { recursive: true });
  await writeFile(
    entry,
    scriptBody ??
      `import { writeFileSync } from 'node:fs';
if (process.argv[2] === '--version') {
  console.log(${JSON.stringify(version)});
} else {
  writeFileSync(
    process.env.TEST_OUT_FILE,
    JSON.stringify({
      argv: process.argv.slice(2),
      path: process.env.PATH,
      reexec: process.env.${MANAGED_CLI_REEXEC_ENV},
      version: ${JSON.stringify(version)},
    }),
  );
  process.exit(42);
}
`,
    { mode: 0o755 },
  );
  return entry;
};

describe('managedCli overlay and handoff', () => {
  it('activates overlay atomically, updates bin symlinks, and prunes versions older than previous', async () => {
    const v1 = await writeFakeEntry('0.1.70');
    await activateManagedCliOverlay(buildManagedOverlayConfig('0.1.70'), v1);
    const v2 = await writeFakeEntry('0.1.75');
    await activateManagedCliOverlay(buildManagedOverlayConfig('0.1.75'), v2);
    const v3 = await writeFakeEntry('0.1.78');
    await activateManagedCliOverlay(buildManagedOverlayConfig('0.1.78'), v3);

    const pointer = await readManagedCliPointer();
    expect(pointer?.version).toBe('0.1.78');
    expect(await readlink(path.join(managedCliBinDir(), 'lh'))).toBe(v3);

    // Keeps active (0.1.78) and previous (0.1.75), prunes 0.1.70.
    expect(existsSync(path.join(managedCliVersionsDir(), '0.1.78'))).toBe(true);
    expect(existsSync(path.join(managedCliVersionsDir(), '0.1.75'))).toBe(true);
    expect(existsSync(path.join(managedCliVersionsDir(), '0.1.70'))).toBe(false);
  });

  it('rejects pointer entries escaping managed-cli/versions', async () => {
    const outside = path.join(home, 'evil.mjs');
    await writeFile(outside, 'console.log("9.9.9")');
    await mkdir(path.dirname(managedCliPointerPath()), { recursive: true });
    await writeFile(managedCliPointerPath(), JSON.stringify({ entry: outside, version: '9.9.9' }));

    expect(await readManagedCliPointer()).toBeUndefined();
  });

  it('hands off to a strictly newer overlay, prepends bin dir to PATH, and forwards exit code', async () => {
    const entry = await writeFakeEntry('0.2.0');
    await activateManagedCliOverlay(buildManagedOverlayConfig('0.2.0'), entry);

    const outFile = path.join(home, 'handoff.json');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: '/usr/local/bin:/usr/bin',
      TEST_OUT_FILE: outFile,
    };
    delete env[MANAGED_CLI_REEXEC_ENV];

    const result = await maybeExecManagedCliOverlay({
      argv: [process.execPath, '/usr/local/bin/lh', 'connect', '--managed'],
      currentVersion: '0.1.78',
      env,
    });

    expect(result).toEqual({ exitCode: 42, handedOff: true, signal: null });
    const captured = JSON.parse(await readFile(outFile, 'utf8'));
    expect(captured.argv).toEqual(['connect', '--managed']);
    expect(captured.reexec).toBe('1');
    expect(captured.path.split(path.delimiter)[0]).toBe(managedCliBinDir());
  });

  it('retires stale overlay activation when base image is already newer or equal', async () => {
    const entry = await writeFakeEntry('0.1.78');
    await activateManagedCliOverlay(buildManagedOverlayConfig('0.1.78'), entry);

    const result = await maybeExecManagedCliOverlay({
      argv: [process.execPath, '/usr/local/bin/lh', 'connect', '--managed'],
      currentVersion: '0.1.78',
      env: { PATH: '/usr/local/bin:/usr/bin' },
    });

    expect(result.handedOff).toBe(false);
    expect(existsSync(managedCliPointerPath())).toBe(false);
    expect(existsSync(path.join(managedCliBinDir(), 'lh'))).toBe(false);
  });

  it('prepends managed bin dir to PATH when already running from the managed overlay', async () => {
    const entry = await writeFakeEntry('0.2.0');
    await activateManagedCliOverlay(buildManagedOverlayConfig('0.2.0'), entry);

    const env: NodeJS.ProcessEnv = { PATH: '/usr/local/bin:/usr/bin' };
    const result = await maybeExecManagedCliOverlay({
      argv: [process.execPath, entry, 'connect', '--managed'],
      currentVersion: '0.2.0',
      env,
    });

    expect(result.handedOff).toBe(false);
    expect(env.PATH?.split(path.delimiter)[0]).toBe(managedCliBinDir());
    expect(prependPathDir('/a', '/b:/a:/c')).toBe('/a:/b:/c');
  });
});

describe('ManagedCliAutoUpdater', () => {
  it('stages newer versions in background, waits while busy, and restarts cleanly once idle', async () => {
    let activeRuns = 1;
    const work = new WorkQueue({
      'agent run': () => activeRuns,
      shell: () => 0,
      terminal: () => 0,
      tunnel: () => 0,
    });
    const fetchLatest = vi.fn().mockResolvedValue('0.1.80');
    const installVersion = vi.fn().mockResolvedValue('/tmp/entry.js');
    const shutdown = vi.fn().mockResolvedValue(undefined);
    const logs: string[] = [];

    const updater = new ManagedCliAutoUpdater({
      currentVersion: '0.1.78',
      fetchLatest,
      handoverRetryMs: 60_000,
      installVersion,
      isConnected: () => true,
      log: (m) => logs.push(m),
      shutdown,
      work,
    });

    // First tick: stages 0.1.80 while an agent run is active, does not interrupt it.
    await updater.tick();
    expect(fetchLatest).toHaveBeenCalledTimes(1);
    expect(installVersion).toHaveBeenCalledWith('0.1.80');
    expect(shutdown).not.toHaveBeenCalled();
    expect(work.closed).toBe(false);

    // Once active work drains, the next tick hands over cleanly without reinstalling.
    activeRuns = 0;
    await updater.tick();
    expect(installVersion).toHaveBeenCalledTimes(1);
    expect(shutdown).toHaveBeenCalledWith(CONNECT_RETRYABLE_EXIT_CODE);
    expect(work.closed).toBe(true);

    updater.stop();
  });

  it('skips a version whose installation fails instead of retrying it in a loop', async () => {
    const work = new WorkQueue({
      'agent run': () => 0,
      shell: () => 0,
      terminal: () => 0,
      tunnel: () => 0,
    });
    const fetchLatest = vi.fn().mockResolvedValue('0.1.81');
    const installVersion = vi.fn().mockRejectedValue(new Error('npm E404'));
    const shutdown = vi.fn().mockResolvedValue(undefined);

    const updater = new ManagedCliAutoUpdater({
      currentVersion: '0.1.78',
      fetchLatest,
      installVersion,
      isConnected: () => true,
      log: () => {},
      shutdown,
      work,
    });

    await updater.tick();
    await updater.tick();
    expect(installVersion).toHaveBeenCalledTimes(1);
    expect(shutdown).not.toHaveBeenCalled();
    updater.stop();
  });
});
