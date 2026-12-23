import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { daemonFiles, readDaemonPid, readOrCreateConnectionId } from '../files';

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

  it('reads a pid only when it is one', () => {
    const file = path.join(dir, 'daemon.pid');
    expect(readDaemonPid(file)).toBeUndefined();
    writeFileSync(file, 'garbage');
    expect(readDaemonPid(file)).toBeUndefined();
    writeFileSync(file, '4242\n');
    expect(readDaemonPid(file)).toBe(4242);
  });
});
