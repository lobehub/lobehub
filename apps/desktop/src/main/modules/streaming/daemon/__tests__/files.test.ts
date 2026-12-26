import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  daemonFiles,
  pinnedDaemonCore,
  readDaemonStatus,
  readOrCreateConnectionId,
  writeDaemonStatus,
} from '../files';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'daemon-files-'));
});
afterEach(() => rmSync(dir, { force: true, recursive: true }));

describe('daemon files', () => {
  it('keeps everything under stream-host in user data', () => {
    const files = daemonFiles('/Users/me/Library/Application Support/LobeHub');
    expect(files.dir).toBe('/Users/me/Library/Application Support/LobeHub/stream-host');
    expect(files.socket).toBe(path.join(files.dir, 'daemon.sock'));
  });

  it('keeps one connection id across restarts', () => {
    const file = path.join(dir, 'stream-host', 'connection-id');
    const first = readOrCreateConnectionId(file);
    expect(readOrCreateConnectionId(file)).toBe(first);
  });

  it('reads a status only when it is one', () => {
    const file = path.join(dir, 'daemon.json');
    expect(readDaemonStatus(file)).toBeUndefined();
    writeFileSync(file, 'garbage');
    expect(readDaemonStatus(file)).toBeUndefined();
    writeDaemonStatus(file, { pid: 4242, script: '/x/streamDaemon.js' });
    expect(readDaemonStatus(file)).toEqual({ pid: 4242, script: '/x/streamDaemon.js' });
  });

  it('pins the core a live daemon runs from', () => {
    const file = path.join(dir, 'daemon.json');
    const cores = '/ota/cores';
    writeDaemonStatus(file, {
      pid: 4242,
      script: '/ota/cores/2.4.0-core.3/dist/streamHost/streamDaemon.js',
    });
    expect(pinnedDaemonCore(file, cores, () => true)).toBe('2.4.0-core.3');
    expect(pinnedDaemonCore(file, cores, () => false)).toBeUndefined();

    // A daemon from the app's builtin core pins no OTA core.
    writeDaemonStatus(file, {
      pid: 4242,
      script:
        '/Applications/LobeHub.app/Contents/Resources/core.asar/dist/streamHost/streamDaemon.js',
    });
    expect(pinnedDaemonCore(file, cores, () => true)).toBeUndefined();
  });
});
