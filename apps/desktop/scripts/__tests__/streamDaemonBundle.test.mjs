import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { build, loadConfigFromFile } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';

const desktopDir = path.resolve(import.meta.dirname, '../..');
const outDir = mkdtempSync(path.join(os.tmpdir(), 'stream-daemon-bundle-'));

afterAll(() => rmSync(outDir, { force: true, recursive: true }));

describe('stream host daemon bundle', () => {
  it('bundles the Node build of its WebSocket client', async () => {
    const loaded = await loadConfigFromFile(
      { command: 'build', mode: 'production' },
      path.join(desktopDir, 'vite.streamDaemon.config.ts'),
    );
    const config = loaded.config;
    await build({
      ...config,
      build: { ...config.build, minify: false, outDir },
      configFile: false,
      logLevel: 'silent',
    });
    const bundle = readFileSync(path.join(outDir, 'streamDaemon.js'), 'utf8');
    // ws's browser entry only throws; the daemon then never reaches Device Gateway.
    expect(bundle).not.toContain('ws does not work in the browser');
  }, 60_000);
});
