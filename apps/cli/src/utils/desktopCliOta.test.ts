import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { desktopCliOtaRoot, requestDesktopCliCheck } from './desktopCliOta';

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'desktop-cli-ota-'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { force: true, recursive: true });
});

describe('desktopCliOtaRoot', () => {
  it('is set only for the CLI the desktop runs under Electron', () => {
    vi.stubEnv('LOBEHUB_CLI_EMBEDDED', '1');
    vi.stubEnv('LOBEHUB_CLI_OTA_ROOT', root);
    // Plain Node: an npm lh that merely inherited the env.
    expect(desktopCliOtaRoot()).toBeUndefined();
    const versions = vi.spyOn(process, 'versions', 'get');
    versions.mockReturnValue({ ...process.versions, electron: '41.0.0' });
    expect(desktopCliOtaRoot()).toBe(root);
    vi.stubEnv('LOBEHUB_CLI_EMBEDDED', '');
    expect(desktopCliOtaRoot()).toBeUndefined();
    versions.mockRestore();
  });
});

describe('requestDesktopCliCheck', () => {
  it('drops a request and returns the answer written after it', async () => {
    writeFileSync(path.join(root, 'last-check.json'), JSON.stringify({ at: 1, outcome: 'old' }));
    const pending = requestDesktopCliCheck(root, { pollMs: 5, timeoutMs: 2000 });
    expect(readFileSync(path.join(root, 'check-request'), 'utf8')).toMatch(/^\d+$/);
    setTimeout(
      () =>
        writeFileSync(
          path.join(root, 'last-check.json'),
          JSON.stringify({ active: '1.2.0', at: Date.now(), outcome: 'updated' }),
        ),
      20,
    );
    await expect(pending).resolves.toMatchObject({ active: '1.2.0', outcome: 'updated' });
  });

  it('gives up when the app does not answer', async () => {
    await expect(requestDesktopCliCheck(root, { pollMs: 5, timeoutMs: 30 })).resolves.toBe(
      undefined,
    );
  });
});
