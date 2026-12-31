import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The build of the service that is tested. A deployment with a build of its own replaces this and
 * then loads the same tests, which proves that its slots leave the protocol as it is.
 */
export const goBuild = {
  /** Settings that only this build has. */
  env: async (): Promise<Record<string, string>> => ({}),
  module: fileURLToPath(new URL('../../../../../../../go', import.meta.url)),
};

const buildGoService = (folder: string) => {
  const binary = path.join(folder, 'oidc');
  execFileSync('go', ['build', '-o', binary, './cmd/oidc'], {
    cwd: goBuild.module,
    stdio: 'inherit',
  });
  return binary;
};

/** Where the process says it listens. One address per port, in any order. */
const addressesIn = (logs: string[]) =>
  logs
    .join('')
    .split('\n')
    .slice(0, -1) // The last line may not be complete.
    .filter((line) => line.includes('"msg":"listening"'))
    .map((line) => `http://${(JSON.parse(line) as { addr: string }).addr}`);

const isReady = async (url: string) => !!(await fetch(`${url}/readyz`).catch(() => undefined))?.ok;

/**
 * Builds the service, starts it and waits until it can reach the database. The system chooses the
 * ports, and the process tells them: a port that was free a moment ago can belong to the service of
 * another test by now, which would answer just as well.
 */
export const startGoService = async (env: Record<string, string>) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'oidc-parity-'));
  const removeFolder = () => rmSync(folder, { force: true, recursive: true });
  const logs: string[] = [];
  const child = spawn(buildGoService(folder), {
    env: {
      OIDC_INTERNAL_ADDR: '127.0.0.1:0',
      ...(env.OIDC_PUBLIC_URL && { OIDC_PUBLIC_ADDR: '127.0.0.1:0' }),
      ...env,
      PATH: process.env.PATH,
    } as unknown as NodeJS.ProcessEnv,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.setEncoding('utf8').on('data', (text: string) => logs.push(text));
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));

  let url: string | undefined;
  let publicOrigin = '';
  for (let attempt = 0; ; attempt++) {
    if (child.exitCode !== null || attempt > 200) {
      child.kill();
      removeFolder();
      throw new Error(`the Go service did not start:\n${logs.join('')}`);
    }
    const origins = addressesIn(logs);
    if (origins.length === (env.OIDC_PUBLIC_URL ? 2 : 1)) {
      // Only the internal port has this check.
      const ready = await Promise.all(origins.map(isReady));
      url = origins.find((_, index) => ready[index]);
      publicOrigin = origins.find((origin) => origin !== url) ?? '';
      if (url) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return {
    logs,
    /** Where the domain of the service itself is answered. Empty when it has none. */
    publicOrigin,
    stop: async () => {
      // Told to stop, it would take requests for another 15 seconds. Package shutdown tests that.
      child.kill('SIGKILL');
      await exited;
      removeFolder();
    },
    url,
  };
};
