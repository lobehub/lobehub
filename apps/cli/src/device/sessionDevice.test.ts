import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearSessionDevice,
  isDeviceIdOmitted,
  readSessionDevice,
  resolveSessionKey,
  writeSessionDevice,
} from './sessionDevice';

describe('isDeviceIdOmitted', () => {
  const argv = (...rest: string[]) => ['node', 'lh', 'device', 'exec', ...rest];

  it('treats a command that starts at `--` as having no device id', () => {
    expect(isDeviceIdOmitted(argv('--', 'ls', '-la'))).toBe(true);
  });

  it('skips options and their values before `--`', () => {
    expect(isDeviceIdOmitted(argv('--cwd', '/tmp', '-e', 'A=1', '-t', '--', 'ls'))).toBe(true);
    expect(isDeviceIdOmitted(argv('--cwd=/tmp', '--', 'ls'))).toBe(true);
  });

  it('reads a leading positional as the device id', () => {
    expect(isDeviceIdOmitted(argv('dev-1', '--', 'ls'))).toBe(false);
    expect(isDeviceIdOmitted(argv('--cwd', '/tmp', 'dev-1', 'ls'))).toBe(false);
  });

  it('is false when the argv is not a `device exec` call', () => {
    expect(isDeviceIdOmitted(['node', 'lh', 'exec', '--', 'ls'])).toBe(false);
  });
});

describe('session device store', () => {
  let home: string;
  const originalTopic = process.env.LOBEHUB_TOPIC_ID;

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'lh-session-device-'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(home, { force: true, recursive: true });
    if (originalTopic === undefined) delete process.env.LOBEHUB_TOPIC_ID;
    else process.env.LOBEHUB_TOPIC_ID = originalTopic;
  });

  it('keys entries by the conversation, falling back to a default entry', () => {
    expect(resolveSessionKey({})).toBe('default');
    expect(resolveSessionKey({ LOBEHUB_TOPIC_ID: 'tpc_abc' })).toBe('tpc_abc');
    expect(resolveSessionKey({ LOBEHUB_TOPIC_ID: '../x' })).toBe('___x');
  });

  it('remembers a device per conversation', () => {
    process.env.LOBEHUB_TOPIC_ID = 'tpc_one';
    writeSessionDevice('dev-1');
    process.env.LOBEHUB_TOPIC_ID = 'tpc_two';
    expect(readSessionDevice()).toBeUndefined();
    writeSessionDevice('dev-2');

    process.env.LOBEHUB_TOPIC_ID = 'tpc_one';
    expect(readSessionDevice()?.deviceId).toBe('dev-1');
    process.env.LOBEHUB_TOPIC_ID = 'tpc_two';
    expect(readSessionDevice()?.deviceId).toBe('dev-2');
  });

  it('forgets the device on clear', () => {
    writeSessionDevice('dev-1', 'k');
    clearSessionDevice('k');
    expect(readSessionDevice('k')).toBeUndefined();
  });
});
