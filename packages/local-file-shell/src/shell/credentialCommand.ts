import { execFile } from 'node:child_process';
import path from 'node:path';

import type { SandboxEnvironment } from '@lobechat/device-sandbox';

import { isManagedCredentialEnv } from '../managedCredentialEnv';
import { credentialSupervisor } from './credentialSupervisor';

interface CredentialCommand {
  command: string;
  cwd?: string;
  env: Record<string, string>;
  sandbox: boolean;
  sandboxNetwork: boolean;
}

interface CredentialCommandResult {
  error?: string;
  exitCode?: number;
  /** Fixed code from the supervisor; see `ManagedCredentialCommandResult` in device-control. */
  reason?: string;
  stderr?: string;
  stdout?: string;
  success: boolean;
}

const failed = (): CredentialCommandResult => ({
  error: 'Managed command unavailable',
  success: false,
});
const timeoutMs = 20_000;

/** Foreground only. Unlike runCommand, this path has no persistent session, output file or logger. */
export async function runCredentialCommand(
  input: CredentialCommand,
): Promise<CredentialCommandResult> {
  if (
    process.platform !== 'linux' ||
    !isManagedCredentialEnv(input.env) ||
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
  // Keep installed tools and the platform's CA trust roots, not arbitrary host credentials,
  // runtime startup flags, client keys, TLS key logging or switches that disable verification.
  const env: SandboxEnvironment = {
    HOME: process.env.HOME,
    LANG: 'C.UTF-8',
    PATH: process.env.PATH ?? '/usr/bin:/bin',
  };
  const caPaths = [
    'CURL_CA_BUNDLE',
    'NODE_EXTRA_CA_CERTS',
    'PGSSLROOTCERT',
    'REQUESTS_CA_BUNDLE',
    'SSL_CERT_DIR',
    'SSL_CERT_FILE',
  ];
  for (const name of caPaths) if (process.env[name]) env[name] = process.env[name];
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
          baseEnv: launch.env,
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
