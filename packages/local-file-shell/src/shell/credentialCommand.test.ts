import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { runCredentialCommand, runOwnCredentialCommand } from './credentialCommand';
import { credentialSupervisor } from './credentialSupervisor';

const hostSupportsLandlock =
  process.platform === 'linux' &&
  ['arm64', 'x64'].includes(process.arch) &&
  (await promisify(execFile)('/usr/bin/python3', [
    '-I',
    '-c',
    'import ctypes,sys; sys.exit(ctypes.CDLL(None).syscall(444,0,0,1)<6)',
  ]).then(
    () => true,
    () => false,
  ));
const hostSupportsPidNamespace =
  process.platform === 'linux' &&
  (await promisify(execFile)('/usr/bin/python3', [
    '-I',
    '-c',
    'import ctypes,os,sys; libc=ctypes.CDLL(None); sys.exit(0 if libc.unshare(0x10000000|0x20000000|0x00020000)==0 else 1)',
  ]).then(
    () => true,
    () => false,
  ));
const hostSupportsJobs = hostSupportsLandlock || hostSupportsPidNamespace;
const job = {
  command: 'printf ok',
  env: { EXAMPLE_TOKEN: 'fixture-token' },
  sandbox: false,
  sandboxNetwork: false,
};
const directories: string[] = [];
const directory = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'credential-command-test-'));
  directories.push(dir);
  return dir;
};

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

it.runIf(!hostSupportsJobs)('refuses to run without process containment', async () => {
  expect(await runCredentialCommand(job)).toMatchObject({ success: false });
});

describe('own self-connected device credential command', () => {
  it('injects env vars, scrubs secrets from stdout/stderr, and omits ambient host secrets', async () => {
    vi.stubEnv('LOBEHUB_JWT', 'ambient-never-forward');
    const result = await runOwnCredentialCommand({
      command:
        process.platform === 'win32'
          ? 'echo out:%EXAMPLE_TOKEN% & echo jwt:%LOBEHUB_JWT%'
          : 'printf "out:%s|jwt:%s" "$EXAMPLE_TOKEN" "${LOBEHUB_JWT:-}"; printf "err:%s" "$EXAMPLE_TOKEN" >&2',
      env: { EXAMPLE_TOKEN: 'fixture-token-999' },
      sandbox: false,
      sandboxNetwork: false,
    });
    expect(result).toMatchObject({
      exitCode: 0,
      success: true,
    });
    expect(result.stdout).toContain('[redacted]');
    expect(result.stdout).not.toContain('fixture-token-999');
    expect(result.stdout).not.toContain('ambient-never-forward');
    if (process.platform !== 'win32') {
      expect(result.stderr).toBe('err:[redacted]');
    }
  });

  it('rejects reserved env names and non-absolute fileEnv paths', async () => {
    expect(
      await runOwnCredentialCommand({
        command: 'echo hi',
        env: { LD_PRELOAD: '/tmp/evil.so' },
        sandbox: false,
        sandboxNetwork: false,
      }),
    ).toMatchObject({ success: false });

    expect(
      await runOwnCredentialCommand({
        command: 'echo hi',
        env: {},
        fileEnv: { VAULT_FILE_SA: 'relative/path.json' },
        sandbox: false,
        sandboxNetwork: false,
      }),
    ).toMatchObject({ success: false });
  });

  it('scrubs extra redactValues and reclaims background descendants on normal exit', async () => {
    const dir = await directory();
    const marker = path.join(dir, 'leaked-descendant');
    const result = await runOwnCredentialCommand({
      command:
        process.platform === 'win32'
          ? 'echo secret-file-line-xyz'
          : `(sleep 0.3; touch ${JSON.stringify(marker)}) >/dev/null 2>&1 & printf 'line:secret-file-line-xyz'`,
      env: { EXAMPLE_TOKEN: 'fixture-token-999' },
      redactValues: ['secret-file-line-xyz'],
      sandbox: false,
      sandboxNetwork: false,
    });
    expect(result).toMatchObject({ exitCode: 0, success: true });
    expect(result.stdout).toContain('[redacted]');
    expect(result.stdout).not.toContain('secret-file-line-xyz');

    if (process.platform !== 'win32') {
      await new Promise((resolve) => setTimeout(resolve, 450));
      expect(existsSync(marker)).toBe(false);
    }
  });
});

it.runIf(process.platform === 'linux' && !hostSupportsJobs)(
  'names missing isolation as the reason',
  async () => {
    expect(await runCredentialCommand(job)).toEqual({
      error: 'Managed command failed',
      reason: 'isolation',
      success: false,
    });
  },
);

describe.runIf(hostSupportsJobs)('contained managed command', () => {
  it('scrubs both streams after joining chunks, overlaps and interrupted suffixes', async () => {
    const result = await runCredentialCommand({
      ...job,
      env: { A_KEY: 'fixture-token', B_KEY: 'token-value' },
      command: `printf 'out:fixture-'; sleep 0.1; printf 'token-value.end'; printf 'err:fixture-' >&2; exit 7`,
    });
    expect(result).toEqual({
      exitCode: 7,
      stderr: 'err:[redacted]',
      stdout: 'out:[redacted].end',
      success: false,
    });
  });

  it('runs an already-installed tool with the platform CA and all scoped database URLs but no platform secrets', async () => {
    const dir = await directory();
    const env = {
      CLOUD_DATABASE_URL: 'fixture-cloud',
      DATABASE_URL: 'fixture-db',
      LOBEHUB_DATABASE_URL: 'fixture-platform-db',
      MARKET_DATABASE_URL: 'fixture-market',
    };
    await writeFile(
      path.join(dir, 'fixture-tool'),
      `#!/bin/sh\nset -eu\n: "\${DATABASE_URL:?}" "\${CLOUD_DATABASE_URL:?}" "\${MARKET_DATABASE_URL:?}" "\${LOBEHUB_DATABASE_URL:?}"\n[ "$SSL_CERT_FILE" = /fixture/ca ] && [ -z "\${LOBEHUB_MANAGED_DEVICE_SECRET+x}" ] && [ -z "\${LOBEHUB_JWT+x}" ] && printf 'ready'\n`,
      { mode: 0o755 },
    );
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
    vi.stubEnv('SSL_CERT_FILE', '/fixture/ca');
    vi.stubEnv('LOBEHUB_MANAGED_DEVICE_SECRET', 'fixture-never-forward');
    vi.stubEnv('LOBEHUB_JWT', 'other-never-forward');
    const result = await runCredentialCommand({
      ...job,
      cwd: dir,
      env,
      // Opening the launching process's environment must be denied even to the same UID. No
      // data is read, printed or inspected; the test uses only the access decision.
      command: `if (exec 3</proc/${process.pid}/environ) 2>/dev/null; then exit 1; fi; fixture-tool`,
    });
    expect(result).toMatchObject({ stdout: 'ready', success: true });
  });

  it.each([
    'PATH',
    'LOBEHUB_CLI_API_KEY',
    'LD_PRELOAD',
    'NODE_OPTIONS',
    'BASH_ENV',
    'SSL_CERT_FILE',
    'GIT_SSL_KEY',
    'invalid-name',
  ])('does not execute with a credential named %s', async (key) => {
    expect(
      await runCredentialCommand({ ...job, env: { ...job.env, [key]: 'fixture' } }),
    ).toMatchObject({ success: false });
  });

  it('returns no partial prefix when the output budget is exceeded', async () => {
    const result = await runCredentialCommand({
      ...job,
      command: `head -c 65530 /dev/zero | tr '\\000' x; printf '%s' "$EXAMPLE_TOKEN"`,
    });
    expect(result).toMatchObject({ reason: 'output', success: false });
    expect(result.stdout).toBeUndefined();
    expect(result.stderr).toBeUndefined();
  });

  it.runIf(hostSupportsLandlock)(
    'reclaims a daemonized descendant even after the foreground shell exits',
    async () => {
      const result = await runCredentialCommand({
        ...job,
        command: `setsid sleep 60 >/dev/null 2>&1 & printf '%s' "$!"; sleep 0.1`,
      });
      expect(result.success).toBe(true);
      expect(() => process.kill(Number(result.stdout), 0)).toThrow(
        expect.objectContaining({ code: 'ESRCH' }),
      );
    },
  );

  it.runIf(hostSupportsLandlock)(
    'terminates the foreground job and detached descendants at its deadline',
    async () => {
      const cwd = await directory();
      const result = await runCredentialCommand({
        ...job,
        cwd,
        command: `setsid sleep 60 >/dev/null 2>&1 & echo "$!" > child; echo "$$" > shell; sleep 60`,
      });
      expect(result).toMatchObject({ reason: 'timeout', success: false });
      for (const file of ['child', 'shell']) {
        const pid = Number(await readFile(path.join(cwd, file), 'utf8'));
        expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
      }
    },
    26_000,
  );

  it('reports a missing working directory as a start failure', async () => {
    const cwd = path.join(await directory(), 'missing');
    expect(await runCredentialCommand({ ...job, cwd })).toMatchObject({
      reason: 'start',
      success: false,
    });
  });

  it('refuses a sandboxed command without an authorized fence root', async () => {
    expect(await runCredentialCommand({ ...job, sandbox: true })).toMatchObject({ success: false });
  });

  it('reclaims a daemonized descendant via /proc/<pid>/stat when /proc/thread-self/children is unavailable', async () => {
    const wrappedSupervisor = `
import builtins
_real_open = builtins.open
def _open_without_proc_children(file, *args, **kwargs):
    if file == '/proc/thread-self/children':
        raise FileNotFoundError(2, 'No such file or directory', file)
    return _real_open(file, *args, **kwargs)
builtins.open = _open_without_proc_children
${credentialSupervisor}
`;
    const result = await new Promise<{ exitCode?: number; stdout?: string; success: boolean }>(
      (resolve, reject) => {
        const child = execFile(
          '/usr/bin/python3',
          ['-I', '-S', '-c', wrappedSupervisor],
          { env: { LANG: 'C.UTF-8' } as unknown as NodeJS.ProcessEnv, maxBuffer: 512 * 1024 },
          (error, stdout) => {
            if (error) {
              reject(error);
              return;
            }
            resolve(JSON.parse(stdout));
          },
        );
        child.stdin?.write(
          `${JSON.stringify({
            argv: [
              '/bin/sh',
              '-c',
              'set -- "$_LH_MANAGED_COMMAND"; unset _LH_MANAGED_COMMAND; exec /bin/sh -c "$1"',
            ],
            baseEnv: { LANG: 'C.UTF-8', PATH: process.env.PATH ?? '/usr/bin:/bin' },
            command: `setsid sleep 60 >/dev/null 2>&1 & printf '%s:%s' "$!" "$EXAMPLE_TOKEN"; sleep 0.1`,
            env: { EXAMPLE_TOKEN: 'fixture-token' },
            timeoutMs: 20_000,
          })}\n`,
        );
      },
    );
    expect(result.success).toBe(true);
    expect(result.stdout).toMatch(/^\d+:\[redacted\]$/);
    const pid = Number(result.stdout?.split(':')[0]);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  });

  it.runIf(hostSupportsPidNamespace)(
    'falls back to an isolated PID namespace when Landlock is unavailable',
    async () => {
      const wrappedSupervisor = `${credentialSupervisor.replace(
        'def has_landlock():',
        'def has_landlock():\n    return False\ndef _unused_has_landlock():',
      )}`;
      const result = await new Promise<{ exitCode?: number; stdout?: string; success: boolean }>(
        (resolve, reject) => {
          const child = execFile(
            '/usr/bin/python3',
            ['-I', '-S', '-c', wrappedSupervisor],
            { env: { LANG: 'C.UTF-8' } as unknown as NodeJS.ProcessEnv, maxBuffer: 512 * 1024 },
            (error, stdout) => {
              if (error) {
                reject(error);
                return;
              }
              resolve(JSON.parse(stdout));
            },
          );
          child.stdin?.write(
            `${JSON.stringify({
              argv: [
                '/bin/sh',
                '-c',
                'set -- "$_LH_MANAGED_COMMAND"; unset _LH_MANAGED_COMMAND; exec /bin/sh -c "$1"',
              ],
              baseEnv: { LANG: 'C.UTF-8', PATH: process.env.PATH ?? '/usr/bin:/bin' },
              command: `if (exec 3</proc/${process.pid}/environ) 2>/dev/null; then exit 1; fi; if kill -0 ${process.pid} 2>/dev/null; then exit 2; fi; printf '%s:%s' "$$" "$EXAMPLE_TOKEN"`,
              env: { EXAMPLE_TOKEN: 'fixture-token' },
              timeoutMs: 20_000,
            })}\n`,
          );
        },
      );
      expect(result.success).toBe(true);
      expect(result.stdout).toBe('1:[redacted]');
    },
  );
});

it.runIf(existsSync('/usr/bin/python3'))(
  'routes spawn_isolated to PID namespace fallback when Landlock is unavailable',
  async () => {
    const supervisorDefs = credentialSupervisor.slice(
      0,
      credentialSupervisor.indexOf('\ntry: result = run()'),
    );
    const { stdout } = await promisify(execFile)('/usr/bin/python3', [
      '-I',
      '-S',
      '-c',
      `${supervisorDefs}
calls = []
has_landlock = lambda: False
spawn_in_pid_namespace = lambda argv, cwd, env: (calls.append((argv, cwd, env)), 'pidns')[1]
res = spawn_isolated(['/bin/sh', '-c', 'true'], '/tmp', {'A': '1'})
print(json.dumps({'res': res, 'calls': calls}))`,
    ]);
    expect(JSON.parse(stdout)).toEqual({
      calls: [[['/bin/sh', '-c', 'true'], '/tmp', { A: '1' }]],
      res: 'pidns',
    });
  },
);

it.runIf(existsSync('/usr/bin/python3'))(
  'reports isolation when the kernel or a seccomp filter denies unshare',
  async () => {
    const supervisorDefs = credentialSupervisor.slice(
      0,
      credentialSupervisor.indexOf('\ntry: result = run()'),
    );
    const { stdout } = await promisify(execFile)('/usr/bin/python3', [
      '-I',
      '-S',
      '-c',
      `${supervisorDefs}
class DeniedLibc:
    def __getattr__(self, name):
        fn = lambda *args: 0 if name == 'prctl' else -1
        setattr(self, name, fn)
        return fn
ctypes.CDLL = lambda *args, **kwargs: DeniedLibc()
try: spawn_in_pid_namespace(['/bin/sh', '-c', 'true'], None, {})
except SpawnFailed as e: print(e.reason)`,
    ]);
    expect(stdout.trim()).toBe('isolation');
  },
);

it.runIf(existsSync('/usr/bin/python3'))(
  'discovers child PIDs from /proc/<pid>/stat when /proc/thread-self/children is absent',
  async () => {
    const procRoot = await directory();
    await Promise.all([
      mkdir(path.join(procRoot, '101')),
      mkdir(path.join(procRoot, '202')),
      mkdir(path.join(procRoot, '303')),
      mkdir(path.join(procRoot, '404')),
      mkdir(path.join(procRoot, 'self')),
    ]);
    await Promise.all([
      writeFile(path.join(procRoot, '101', 'stat'), '101 (sh) S 42 101 101 0 -1\n'),
      writeFile(path.join(procRoot, '202', 'stat'), '202 (my (tricky) proc) R 42 202 202 0 -1\n'),
      writeFile(path.join(procRoot, '303', 'stat'), '303 (other) S 1 303 303 0 -1\n'),
      // 404 intentionally has no stat file to simulate a process exiting mid-scan.
    ]);

    const supervisorDefs = credentialSupervisor.slice(
      0,
      credentialSupervisor.indexOf('\ntry: result = run()'),
    );
    const { stdout } = await promisify(execFile)('/usr/bin/python3', [
      '-I',
      '-S',
      '-c',
      `${supervisorDefs}
import io
print(json.dumps({
    'fallback': sorted(child_pids(None, b'42', ${JSON.stringify(procRoot)})),
    'procChildren': child_pids(io.BytesIO(b'101 202\\n'), b'42', ${JSON.stringify(procRoot)}),
}))`,
    ]);
    expect(JSON.parse(stdout)).toEqual({
      fallback: [101, 202],
      procChildren: [101, 202],
    });
  },
);
