import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type MaintenanceConfig, runMaintenanceWorker } from './maintenanceWorker';

let directory: string;
let config: MaintenanceConfig;
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'cli-maintenance-'));
  config = {
    entry: path.join(directory, 'entry.mjs'),
    executable: process.execPath,
    operation: {
      fromInstanceId: 'old',
      id: 'one',
      kind: 'restart',
      stage: 'restarting',
      targetVersion: '1.2.3',
    },
    parentPid: process.pid,
    receiptPath: path.join(directory, 'receipt.json'),
    restartArgs: [
      'connect',
      '--workspace',
      'workspace-42',
      '--public',
      '--gateway',
      'wss://gateway.test',
      '--device-id',
      'custom device',
    ],
    statePath: path.join(directory, 'state.json'),
  };
  await writeFile(
    config.entry,
    `import { writeFileSync } from 'node:fs';
if (process.argv[2] === '--version') console.log('1.2.3');
else writeFileSync(${JSON.stringify(path.join(directory, 'args.json'))}, JSON.stringify(process.argv.slice(2)));`,
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { force: true, recursive: true });
});

describe('independent CLI maintenance worker', () => {
  it('keeps the old connection alive when installation fails', async () => {
    config.install = { command: process.execPath, args: ['-e', 'process.exit(7)'] };
    const ready = vi.fn();
    await expect(runMaintenanceWorker(config, ready)).rejects.toThrow('failed (7)');
    expect(ready).not.toHaveBeenCalled();
    expect(JSON.parse(await readFile(config.statePath, 'utf8'))).toMatchObject({
      stage: 'failed',
      id: 'one',
    });
    expect(await readFile(config.receiptPath, 'utf8')).toBe(
      await readFile(config.statePath, 'utf8'),
    );
  });

  it('does not stop the daemon if the installed entry reports the wrong version', async () => {
    config.operation.targetVersion = '1.2.4';
    const ready = vi.fn();
    await expect(runMaintenanceWorker(config, ready)).rejects.toThrow('did not match');
    expect(ready).not.toHaveBeenCalled();
    await expect(readFile(path.join(directory, 'args.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('waits for the old process to exit and preserves workspace, public and custom connection args', async () => {
    const old = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    await once(old, 'spawn');
    config.parentPid = old.pid!;
    const exited = once(old, 'exit');
    try {
      await runMaintenanceWorker(config, () => old.kill('SIGTERM'));
      await exited;
      expect(JSON.parse(await readFile(path.join(directory, 'args.json'), 'utf8'))).toEqual([
        'connect',
        '--workspace',
        'workspace-42',
        '--public',
        '--gateway',
        'wss://gateway.test',
        '--device-id',
        'custom device',
        '--daemon',
      ]);
      expect(JSON.parse(await readFile(config.statePath, 'utf8')).stage).toBe('restarting');
    } finally {
      if (old.exitCode === null && old.signalCode === null) old.kill('SIGTERM');
    }
  });

  it('leaves the replacement to systemd when there are no daemon relaunch arguments', async () => {
    const old = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    await once(old, 'spawn');
    config.parentPid = old.pid!;
    config.restartArgs = undefined;
    try {
      await runMaintenanceWorker(config, () => old.kill('SIGTERM'));
      await expect(readFile(path.join(directory, 'args.json'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      expect(JSON.parse(await readFile(config.statePath, 'utf8')).stage).toBe('restarting');
    } finally {
      if (old.exitCode === null && old.signalCode === null) old.kill('SIGTERM');
    }
  });

  it('installs and activates a managed user-space CLI overlay without activating on version mismatch', async () => {
    const old = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    await once(old, 'spawn');
    const managedRoot = path.join(directory, 'managed-cli');
    const versionsDir = path.join(managedRoot, 'versions');
    const prefixDir = path.join(versionsDir, '2.0.0');
    const entry = path.join(prefixDir, 'node_modules', '@lobehub', 'cli', 'dist', 'index.js');
    const binDir = path.join(managedRoot, 'bin');
    const pointerPath = path.join(managedRoot, 'pointer.json');

    // Simulate a previous older version that should be pruned once 2.0.0 activates.
    await mkdir(path.join(versionsDir, '1.0.0'), { recursive: true });
    await mkdir(path.join(versionsDir, '1.5.0'), { recursive: true });
    await writeFile(
      pointerPath,
      JSON.stringify({
        entry: path.join(
          versionsDir,
          '1.5.0',
          'node_modules',
          '@lobehub',
          'cli',
          'dist',
          'index.js',
        ),
        version: '1.5.0',
      }),
    );

    config.parentPid = old.pid!;
    config.restartArgs = undefined;
    config.entry = entry;
    config.operation.kind = 'update';
    config.operation.targetVersion = '2.0.0';
    config.managedOverlay = {
      binDir,
      binNames: ['lh', 'lobe', 'lobehub'],
      pinned: true,
      pointerPath,
      prefixDir,
      version: '2.0.0',
      versionsDir,
    };
    config.install = {
      args: [
        '-e',
        `const fs=require('node:fs'),p=require('node:path');fs.mkdirSync(p.dirname(${JSON.stringify(entry)}),{recursive:true});fs.writeFileSync(${JSON.stringify(entry)},'if(process.argv[2]==="--version")console.log("2.0.0");');`,
      ],
      command: process.execPath,
    };

    try {
      await runMaintenanceWorker(config, () => old.kill('SIGTERM'));
      const pointer = JSON.parse(await readFile(pointerPath, 'utf8'));
      expect(pointer).toMatchObject({ entry, pinned: true, version: '2.0.0' });
      expect(await readlink(path.join(binDir, 'lh'))).toBe(entry);
      // 1.5.0 (previous) and 2.0.0 (active) stay; 1.0.0 is pruned.
      await expect(readFile(path.join(versionsDir, '1.0.0'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      if (old.exitCode === null && old.signalCode === null) old.kill('SIGTERM');
    }
  });
});
