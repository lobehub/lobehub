import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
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

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

/** Builds the service, starts it and waits until it can reach the database. */
export const startGoService = async (port: number, env: Record<string, string>) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'oidc-parity-'));
  const removeFolder = () => rmSync(folder, { force: true, recursive: true });
  const logs: string[] = [];
  const child = spawn(buildGoService(folder), {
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
  // Without tokens, only the port for the metrics answers a request like this.
  const health = env.OIDC_METRICS_ADDR ? `http://${env.OIDC_METRICS_ADDR}` : url;
  for (let attempt = 0; ; attempt++) {
    if (child.exitCode !== null || attempt > 200) {
      child.kill();
      removeFolder();
      throw new Error(`the Go service did not start:\n${logs.join('')}`);
    }
    const ready = await fetch(`${health}/readyz`).catch(() => undefined);
    if (ready?.ok) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return {
    logs,
    stop: async () => {
      child.kill('SIGTERM');
      await exited;
      removeFolder();
    },
    url,
  };
};
