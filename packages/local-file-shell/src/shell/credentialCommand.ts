import { execFile, spawn } from 'node:child_process';
import path from 'node:path';

import type { SandboxEnvironment } from '@lobechat/device-sandbox';
import treeKill from 'tree-kill';

import { isManagedCredentialEnv } from '../managedCredentialEnv';
import { credentialSupervisor } from './credentialSupervisor';

export interface CredentialCommand {
  command: string;
  cwd?: string;
  env: Record<string, string>;
  /** Safe env vars mapping to staged protected file paths (e.g. `VAULT_FILE_*`). */
  fileEnv?: Record<string, string>;
  /** Additional secret values (such as staged file contents) to scrub from output. */
  redactValues?: readonly string[];
  sandbox: boolean;
  sandboxNetwork: boolean;
}

export interface CredentialCommandResult {
  error?: string;
  exitCode?: number;
  /** Fixed code from the supervisor; see `ManagedCredentialCommandResult` in device-control. */
  reason?: string;
  stderr?: string;
  stdout?: string;
  success: boolean;
}

const failed = (reason?: string): CredentialCommandResult => ({
  error: reason ? 'Managed command failed' : 'Managed command unavailable',
  ...(reason ? { reason } : {}),
  success: false,
});
const timeoutMs = 20_000;
const outputLimitBytes = 64 * 1024;
const caPaths = [
  'CURL_CA_BUNDLE',
  'NODE_EXTRA_CA_CERTS',
  'PGSSLROOTCERT',
  'REQUESTS_CA_BUNDLE',
  'SSL_CERT_DIR',
  'SSL_CERT_FILE',
];
const SAFE_FILE_ENV_NAME = /^[A-Z][A-Z0-9_]{0,127}$/;
const RESERVED_FILE_ENV_PREFIX =
  /^(?:BASH|CURL|DYLD|GIT|LD|LOBEHUB|NODE|NPM_CONFIG|OPENSSL|PATH$|PYTHON|SHELL$|SSL|SSH|SYSTEMD|HOME$)(?:_|$)/;

const isValidFileEnv = (fileEnv: Record<string, string> | undefined): boolean => {
  if (fileEnv === undefined) return true;
  const proto = Object.getPrototypeOf(fileEnv);
  if (proto !== null && proto !== Object.prototype) return false;
  const entries = Object.entries(fileEnv);
  return (
    entries.length <= 16 &&
    entries.every(
      ([name, value]) =>
        SAFE_FILE_ENV_NAME.test(name) &&
        !RESERVED_FILE_ENV_PREFIX.test(name) &&
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= 4096 &&
        !value.includes('\0') &&
        path.isAbsolute(value),
    )
  );
};

const hasValidCredentialPayload = (input: CredentialCommand): boolean => {
  if (!isValidFileEnv(input.fileEnv)) return false;
  const envEntries = Object.keys(input.env ?? {});
  const fileEntries = Object.keys(input.fileEnv ?? {});
  if (envEntries.length === 0) return fileEntries.length > 0;
  return isManagedCredentialEnv(input.env);
};

const buildBaseEnv = (): SandboxEnvironment => {
  const env: SandboxEnvironment = {
    HOME: process.env.HOME,
    LANG: 'C.UTF-8',
    PATH: process.env.PATH ?? (process.platform === 'win32' ? '' : '/usr/bin:/bin'),
  };
  if (process.platform === 'win32') {
    for (const name of ['ComSpec', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE']) {
      if (process.env[name]) env[name] = process.env[name];
    }
  } else if (process.env.TMPDIR) {
    env.TMPDIR = process.env.TMPDIR;
  }
  for (const name of caPaths) if (process.env[name]) env[name] = process.env[name];
  return env;
};

/** Scrub secret values (raw, JSON-escaped, URL-encoded, base64) from command output. */
const redactOutput = (raw: Buffer, secretValues: readonly string[]): string => {
  let text = raw.toString('utf8');
  if (!text) return text;
  const patterns = new Set<string>();
  for (const value of secretValues) {
    if (value.length < 4) continue;
    patterns.add(value);
    const jsonEscaped = JSON.stringify(value).slice(1, -1);
    if (jsonEscaped.length >= 4) patterns.add(jsonEscaped);
    const urlEncoded = encodeURIComponent(value);
    if (urlEncoded.length >= 4) patterns.add(urlEncoded);
    const b64 = Buffer.from(value, 'utf8').toString('base64');
    if (b64.length >= 6) patterns.add(b64);
  }
  const sorted = [...patterns].sort((a, b) => b.length - a.length);
  for (const secret of sorted) {
    if (text.includes(secret)) text = text.replaceAll(secret, '[redacted]');
  }
  return text;
};

const killProcessTree = (pid: number | undefined) => {
  if (!pid) return;
  if (process.platform !== 'win32') {
    try {
      // Child is spawned detached in its own process group, so `-pid` reaps
      // detached/background descendants retaining credential env vars too.
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Process group may already have exited.
    }
  }
  try {
    treeKill(pid, 'SIGKILL', () => {});
  } catch {
    // Best-effort process tree cleanup.
  }
};

/** Foreground only. Unlike runCommand, this path has no persistent session, output file or logger. */
export async function runCredentialCommand(
  input: CredentialCommand,
): Promise<CredentialCommandResult> {
  if (
    process.platform !== 'linux' ||
    !hasValidCredentialPayload(input) ||
    (input.cwd !== undefined && !path.isAbsolute(input.cwd)) ||
    (input.sandbox && !input.cwd)
  )
    return failed();

  // SRT may log launch diagnostics. It sees only this fixed trampoline, host paths and policy,
  // never the redeemed command or credentials. The supervisor supplies those privately at spawn.
  const command = {
    args: ['-c', 'set -- "$_LH_MANAGED_COMMAND"; unset _LH_MANAGED_COMMAND; exec /bin/sh -c "$1"'],
    cmd: '/bin/sh',
  };
  const env = buildBaseEnv();
  let release: (() => void) | undefined;
  let expired = false;
  let cancel: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  const run = async () => {
    let launch = { ...command, env };
    if (input.sandbox) {
      const { createLocalSandboxPolicy, createSandboxLaunchPlan } =
        await import('@lobechat/device-sandbox');
      const plan = await createSandboxLaunchPlan({
        command,
        cwd: input.cwd,
        env,
        policy: {
          ...createLocalSandboxPolicy(input.cwd!, { allowNetwork: input.sandboxNetwork }),
          envAllowlist: caPaths,
        },
      });
      release = plan.release;
      if (!plan.sandboxed || !plan.capability.networkIsolation)
        return { ...failed(), reason: 'isolation' };
      launch = plan;
    }
    // A slow sandbox initialization must not start a command after its caller timed out.
    if (expired) return failed();
    return new Promise<CredentialCommandResult>((resolve) => {
      const helperEnv: SandboxEnvironment = { LANG: 'C.UTF-8' };
      const child = execFile(
        '/usr/bin/python3',
        ['-I', '-S', '-c', credentialSupervisor],
        {
          // Node accepts a partial environment; the app's ambient ProcessEnv requires Next flags.
          env: helperEnv as NodeJS.ProcessEnv,
          maxBuffer: 512 * 1024,
        },
        (error, stdout) => {
          if (!error) {
            try {
              resolve(JSON.parse(stdout));
              return;
            } catch {
              /* no raw helper diagnostics */
            }
          }
          resolve(failed());
        },
      );
      cancel = () => child.stdin?.end();
      // The pipe remains open. Its EOF (including an abrupt CLI exit) tells the subreaper to
      // reclaim the job. EPIPE is reported through the child's completion, without the payload.
      child.stdin?.on('error', () => {});
      child.stdin?.write(
        JSON.stringify({
          argv: [launch.cmd, ...launch.args],
          baseEnv: { ...launch.env, ...input.fileEnv },
          command: input.command,
          cwd: input.cwd,
          env: input.env,
          timeoutMs,
        }) + '\n',
      );
    });
  };
  try {
    return await Promise.race([
      run().finally(() => release?.()),
      new Promise<CredentialCommandResult>((resolve) => {
        timer = setTimeout(() => {
          expired = true;
          cancel?.();
          resolve(failed());
        }, timeoutMs + 1000);
      }),
    ]);
  } catch {
    return failed();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Cross-platform foreground credential command runner for the requester's own
 * self-connected remote device (macOS, Windows, Linux). Injects redeemed env
 * variables and optional staged vault file paths only into the child process,
 * scrubs secret values from stdout/stderr, and enforces the same 20s timeout
 * and 64 KiB output cap.
 */
export async function runOwnCredentialCommand(
  input: CredentialCommand,
): Promise<CredentialCommandResult> {
  if (
    !hasValidCredentialPayload(input) ||
    (input.cwd !== undefined && !path.isAbsolute(input.cwd)) ||
    (input.sandbox && !input.cwd)
  )
    return failed();

  const command =
    process.platform === 'win32'
      ? { args: ['/d', '/s', '/c', input.command], cmd: process.env.ComSpec || 'cmd.exe' }
      : {
          args: [
            '-c',
            'set -- "$_LH_MANAGED_COMMAND"; unset _LH_MANAGED_COMMAND; exec /bin/sh -c "$1"',
          ],
          cmd: '/bin/sh',
        };

  const baseEnv = buildBaseEnv();
  let releaseSandbox: (() => void) | undefined;
  let expired = false;
  let cancel: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;

  const run = async (): Promise<CredentialCommandResult> => {
    let launch = { ...command, env: baseEnv };
    if (input.sandbox) {
      // On Windows, srt-win starts the child with a clean profile env and only
      // forwards variables passed as `--env` argv entries (visible in process
      // listings). Fail closed rather than running without credentials or
      // leaking secrets onto the broker command line.
      if (process.platform === 'win32') return failed('isolation');
      const { createLocalSandboxPolicy, createSandboxLaunchPlan } =
        await import('@lobechat/device-sandbox');
      const plan = await createSandboxLaunchPlan({
        command,
        cwd: input.cwd,
        env: baseEnv,
        policy: {
          ...createLocalSandboxPolicy(input.cwd!, { allowNetwork: input.sandboxNetwork }),
          envAllowlist: caPaths,
        },
      });
      releaseSandbox = plan.release;
      if (!plan.sandboxed || !plan.capability.networkIsolation) return failed('isolation');
      launch = plan;
    }
    if (expired) return failed('timeout');

    const childEnv: Record<string, string | undefined> = {
      ...launch.env,
      ...input.fileEnv,
      ...input.env,
      ...(process.platform !== 'win32' ? { _LH_MANAGED_COMMAND: input.command } : {}),
    };

    return new Promise<CredentialCommandResult>((resolve) => {
      let settled = false;
      const done = (result: CredentialCommandResult) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      let child;
      try {
        child = spawn(launch.cmd, launch.args, {
          cwd: input.cwd,
          detached: process.platform !== 'win32',
          env: childEnv as NodeJS.ProcessEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {
        done(failed('start'));
        return;
      }

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let totalBytes = 0;

      const abortWith = (reason: string) => {
        killProcessTree(child.pid);
        done(failed(reason));
      };

      cancel = () => abortWith('timeout');

      const onChunk = (target: Buffer[]) => (chunk: Buffer) => {
        if (settled) return;
        totalBytes += chunk.byteLength;
        if (totalBytes > outputLimitBytes) {
          abortWith('output');
          return;
        }
        target.push(chunk);
      };

      child.stdout?.on('data', onChunk(stdoutChunks));
      child.stderr?.on('data', onChunk(stderrChunks));
      child.on('error', () => {
        killProcessTree(child.pid);
        done(failed('start'));
      });
      // Reclaim background descendants immediately when the foreground leader
      // exits, before waiting for stdio pipes held open by detached children.
      child.on('exit', () => {
        killProcessTree(child.pid);
      });
      child.on('close', (code) => {
        killProcessTree(child.pid);
        if (settled) return;
        if (code === null || code < 0) {
          done(failed());
          return;
        }
        const secrets = [...Object.values(input.env), ...(input.redactValues ?? [])];
        const stdout = redactOutput(Buffer.concat(stdoutChunks), secrets);
        const stderr = redactOutput(Buffer.concat(stderrChunks), secrets);
        if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > outputLimitBytes) {
          done(failed('output'));
          return;
        }
        done({ exitCode: code, stderr, stdout, success: code === 0 });
      });
    });
  };

  try {
    return await Promise.race([
      run().finally(() => releaseSandbox?.()),
      new Promise<CredentialCommandResult>((resolve) => {
        timer = setTimeout(() => {
          expired = true;
          cancel?.();
          resolve(failed('timeout'));
        }, timeoutMs);
      }),
    ]);
  } catch {
    return failed();
  } finally {
    clearTimeout(timer);
  }
}
