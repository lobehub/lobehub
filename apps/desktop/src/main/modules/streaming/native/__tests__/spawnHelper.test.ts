import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { bundledRemoteApp, prepareHelperLog } from '../spawnHelper';

describe('prepareHelperLog', () => {
  it('keeps the helper log in the logs folder, starting a new one once it is over the limit', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'helper-log-'));
    const logFile = prepareHelperLog(path.join(dir, 'Logs'), 10);
    expect(logFile).toBe(path.join(dir, 'Logs', 'stream-helper.log'));

    writeFileSync(logFile, 'small');
    expect(prepareHelperLog(path.join(dir, 'Logs'), 10)).toBe(logFile);
    expect(readFileSync(logFile, 'utf8')).toBe('small');

    writeFileSync(logFile, 'more than ten bytes');
    prepareHelperLog(path.join(dir, 'Logs'), 10);
    expect(readFileSync(`${logFile}.1`, 'utf8')).toBe('more than ten bytes');
    expect(() => statSync(logFile)).toThrow();
  });
});

describe('bundledRemoteApp', () => {
  const resources = '/Applications/LobeHub.app/Contents/Resources';
  const remoteApp = path.join(resources, '..', 'Helpers', 'LobeHub Remote.app');

  it('finds LobeHub Remote inside the app on macOS', () => {
    expect(bundledRemoteApp(resources, { exists: () => true, platform: 'darwin' })).toBe(remoteApp);
  });

  it('is absent from a macOS build without it, on other platforms, and without resources', () => {
    expect(
      bundledRemoteApp(resources, { exists: () => false, platform: 'darwin' }),
    ).toBeUndefined();
    expect(bundledRemoteApp(resources, { exists: () => true, platform: 'win32' })).toBeUndefined();
    expect(bundledRemoteApp(undefined, { exists: () => true, platform: 'darwin' })).toBeUndefined();
  });
});
