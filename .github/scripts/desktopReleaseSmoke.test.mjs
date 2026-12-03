import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { assertDesktopStartup, findPackagedExecutable } from './desktopReleaseSmoke.mjs';

const ready = {
  packaged: true,
  coreSource: 'builtin',
  rendererUrl: 'app://renderer/onboarding',
  rendered: true,
  bridgeIdentity: { isIdentityResolved: true },
  errors: [],
};

test('packaged startup accepts a rendered local app with a working preload IPC roundtrip', () => {
  assert.doesNotThrow(() => assertDesktopStartup(ready));
});

for (const [name, override] of [
  ['rescue window', { coreSource: 'rescue' }],
  ['unpackaged development app', { packaged: false }],
  ['fallback error page', { rendererUrl: 'file:///resources/error.html' }],
  ['empty renderer', { rendered: false }],
  ['missing preload IPC', { bridgeIdentity: undefined }],
  ['renderer exception', { errors: ['TypeError: missing overlay API'] }],
]) {
  test(`packaged startup rejects a ${name}`, () => {
    assert.throws(
      () => assertDesktopStartup({ ...ready, ...override }),
      /startup|renderer|preload|core/i,
    );
  });
}

test('the Linux smoke runner locates the packaged app without launching Chromium helpers', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'desktop-smoke-executable-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ['LobeHub', 'chrome-sandbox', 'chrome_crashpad_handler', 'libEGL.so'])
    await writeFile(path.join(root, name), Buffer.from([0x7f, 0x45, 0x4c, 0x46]), { mode: 0o755 });
  assert.equal(await findPackagedExecutable(root), path.join(root, 'LobeHub'));
  await writeFile(path.join(root, 'AnotherApp'), Buffer.from([0x7f, 0x45, 0x4c, 0x46]), {
    mode: 0o755,
  });
  await assert.rejects(findPackagedExecutable(root), /exactly one/i);
});
