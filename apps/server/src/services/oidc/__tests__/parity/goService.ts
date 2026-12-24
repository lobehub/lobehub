import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * The build of the service that is tested. A deployment with a build of its own replaces this and
 * then loads the same tests, which proves that its slots leave the protocol as it is.
 */
export const goBuild = {
  /** Settings that only this build has. */
  env: async (): Promise<Record<string, string>> => ({}),
  module: new URL('../../../../../../../go', import.meta.url).pathname,
};

/** Builds the OIDC service once per test run. */
export const buildGoService = () => {
  const binary = path.join(mkdtempSync(path.join(tmpdir(), 'oidc-parity-')), 'oidc');
  execFileSync('go', ['build', '-o', binary, './cmd/oidc'], {
    cwd: goBuild.module,
    stdio: 'inherit',
  });
  return binary;
};

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

/** Starts the service and waits until it can reach the database. */
export const startGoService = async (binary: string, port: number, env: Record<string, string>) => {
  const logs: string[] = [];
  const child = spawn(binary, {
    env: {
      ...env,
      OIDC_INTERNAL_ADDR: `127.0.0.1:${port}`,
      PATH: process.env.PATH,
    } as unknown as NodeJS.ProcessEnv,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.setEncoding('utf8').on('data', (text: string) => logs.push(text));
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));

  const url = `http://127.0.0.1:${port}`;
  for (let attempt = 0; ; attempt++) {
    if (child.exitCode !== null || attempt > 200)
      throw new Error(`the Go service did not start:\n${logs.join('')}`);
    const ready = await fetch(`${url}/readyz`).catch(() => undefined);
    if (ready?.ok) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return {
    logs,
    stop: async () => {
      child.kill('SIGTERM');
      await exited;
    },
    url,
  };
};
