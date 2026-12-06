import { mkdtemp, open, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function assertDesktopStartup(snapshot) {
  if (!snapshot.packaged || snapshot.coreSource !== 'builtin')
    throw new Error('Desktop startup did not load the packaged builtin core');
  if (!snapshot.rendererUrl.startsWith('app://renderer/') || !snapshot.rendered)
    throw new Error('Desktop startup did not render the bundled application');
  if (typeof snapshot.bridgeIdentity?.isIdentityResolved !== 'boolean')
    throw new Error('Desktop preload IPC roundtrip failed');
  if (snapshot.errors.length)
    throw new Error(`Desktop renderer startup failed: ${snapshot.errors.join('\n')}`);
}

export async function findPackagedExecutable(input) {
  const resolved = path.resolve(input);
  if ((await stat(resolved)).isFile()) return resolved;
  const candidates = [];
  for (const entry of await readdir(resolved, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.includes('.') || entry.name.startsWith('chrome')) continue;
    const executable = path.join(resolved, entry.name);
    if (!((await stat(executable)).mode & 0o111)) continue;
    const file = await open(executable);
    try {
      const header = Buffer.alloc(4);
      await file.read(header, 0, 4, 0);
      if (header.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) candidates.push(executable);
    } finally {
      await file.close();
    }
  }
  if (candidates.length !== 1)
    throw new Error(`Expected exactly one packaged Linux executable, found ${candidates.length}`);
  return candidates[0];
}

export async function smokeDesktop(input) {
  const { _electron } = await import('playwright');
  const executablePath = await findPackagedExecutable(input);
  const profile = await mkdtemp(path.join(os.tmpdir(), 'desktop-release-smoke-'));
  let application;
  let child;
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    application = await _electron.launch({
      executablePath,
      args: [`--user-data-dir=${profile}`, '--use-mock-keychain', '--no-sandbox', '--disable-gpu'],
      env,
      timeout: 90_000,
    });
    child = application.process();
    const errors = [];
    const observe = (page) => page.on('pageerror', (error) => errors.push(error.message));
    application.on('window', observe);
    application.windows().forEach(observe);
    await application.evaluate(({ app }) => app.whenReady().then(() => undefined));
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null)
        throw new Error('Packaged Desktop exited before its renderer became ready');
      for (const page of application.windows()) {
        if (
          !page.url().startsWith('app://renderer/') ||
          /\/(?:overlay|popup)\.html/.test(page.url())
        )
          continue;
        await page.waitForFunction(
          () =>
            document.getElementById('root')?.childElementCount > 0 &&
            typeof window.electronAPI?.getDesktopBootstrapIdentity === 'function',
          undefined,
          { timeout: Math.max(1, deadline - Date.now()) },
        );
        // Keep observing briefly so a crash immediately after React mounts fails.
        await page.waitForTimeout(1500);
        const shell = await application.evaluate(({ app }) => ({
          packaged: app.isPackaged,
          coreSource: globalThis.__SHELL__?.source,
        }));
        const renderer = await page.evaluate(() => ({
          rendererUrl: window.location.href,
          rendered: (document.getElementById('root')?.childElementCount ?? 0) > 0,
          bridgeIdentity: window.electronAPI?.getDesktopBootstrapIdentity(),
        }));
        const snapshot = { ...shell, ...renderer, errors };
        assertDesktopStartup(snapshot);
        return snapshot;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('Desktop startup timed out without a rendered bundled application');
  } finally {
    try {
      await application?.close();
    } finally {
      if (child && child.exitCode === null) child.kill('SIGKILL');
      await rm(profile, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (!process.argv[2])
      throw new Error('A packaged executable or Linux unpacked directory is required');
    console.log(JSON.stringify(await smokeDesktop(process.argv[2])));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
