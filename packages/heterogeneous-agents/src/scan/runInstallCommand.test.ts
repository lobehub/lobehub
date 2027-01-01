import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildInstallEnv, runInstallCommand } from './runInstallCommand';

/** Runs real `bash`: what these cover is how the shell behaves, not how it is called. */
describe.skipIf(process.platform === 'win32')('runInstallCommand', () => {
  let dir: string;
  const run = (command: string, env: Record<string, string> = {}, timeoutMs = 10_000) =>
    runInstallCommand(command, {
      env: { HOME: dir, PATH: process.env.PATH, ...env } as unknown as NodeJS.ProcessEnv,
      timeoutMs,
    });

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'install-command-'));
  });
  afterEach(() => rm(dir, { force: true, recursive: true }));

  it('returns the last lines of an install, without terminal colors', async () => {
    await expect(run(`printf '\\033[32mInstalled\\033[0m\\n'`)).resolves.toBe('Installed');
  });

  it('fails when the download fails, though an empty script would run fine', async () => {
    await expect(run('sh -c "echo no route to host >&2; exit 6" | bash')).rejects.toThrow(
      'no route to host\nThe installer exited with code 6',
    );
  });

  it('keeps the host’s secrets from the installer', async () => {
    const output = await run('env', {
      ANTHROPIC_API_KEY: 'sk-secret',
      LOBEHUB_JWT: 'jwt-secret',
      https_proxy: 'http://proxy:8080',
    });
    expect(output).not.toContain('secret');
    expect(output).toContain('https_proxy=http://proxy:8080');
    expect(output).toContain(`HOME=${dir}`);
  });

  it('still tells an installer that it runs under sudo', () => {
    expect(buildInstallEnv({ SUDO_USER: 'dev' } as unknown as NodeJS.ProcessEnv)).toEqual({
      SUDO_USER: 'dev',
    });
  });

  it('gives the installer nothing to wait for an answer on', async () => {
    await expect(run('read -r answer; echo "asked: [$answer]"')).resolves.toBe('asked: []');
    await expect(run('(exec 3</dev/tty) 2>/dev/null && echo terminal || echo none')).resolves.toBe(
      'none',
    );
  });

  it('stops waiting for a process that left the install’s session', async () => {
    const pidFile = path.join(dir, 'pid');
    // `detached` is a portable `setsid`, which macOS lacks.
    const escape = `require('child_process').spawn('sleep',['20'],{detached:true,stdio:'inherit'})`;
    try {
      await expect(
        run(
          `"${process.execPath}" -e "const c=${escape};require('fs').writeFileSync('${pidFile}',String(c.pid))"`,
          {},
          1500,
        ),
      ).rejects.toThrow('did not finish within');
    } finally {
      process.kill(Number(await readFile(pidFile, 'utf8')), 'SIGKILL');
    }
  });

  it('ends an install that hangs, together with what it started', async () => {
    const pidFile = path.join(dir, 'pid');
    await expect(run(`sleep 60 & echo $! > ${pidFile}; wait`, {}, 1500)).rejects.toThrow(
      'did not finish within',
    );
    const pid = Number(await readFile(pidFile, 'utf8'));
    await expect
      .poll(() => {
        try {
          process.kill(pid, 0);
          return 'alive';
        } catch {
          return 'gone';
        }
      })
      .toBe('gone');
  });
});
