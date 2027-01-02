import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { type RemoteControlAccount, sameAccount } from './remoteControlCondition';
import { REMOTE_CONTROL_SERVICE, type RemoteControlServiceState } from './remoteControlService';

/** Windows' ERROR_CANCELLED: the person said No to the UAC prompt (or closed it). */
export const ERROR_CANCELLED = 1223;
/** The service's own control code for "turned off by the user" (the program's Install.h). */
export const DISABLE_CONTROL = 128;
/** Overrides where lobehub-remote-control.exe is, for development builds. */
export const REMOTE_CONTROL_DIR_ENV = 'LOBEHUB_REMOTE_CONTROL_DIR';
export const REMOTE_CONTROL_PROGRAM = 'lobehub-remote-control.exe';

/** The folder LobeHub ships the program in; the service also takes publisher updates from it. */
export const remoteControlDir = (resourcesPath: string, env: NodeJS.ProcessEnv = process.env) =>
  env[REMOTE_CONTROL_DIR_ENV] || path.join(resourcesPath, 'remote-control');

/**
 * Whether this package carries the program. It is built from LobeHub Cloud's sources: a build
 * without them ships none, and remote control is then not offered.
 */
export const remoteControlShipped = (
  resourcesPath: string,
  env: NodeJS.ProcessEnv = process.env,
  exists: (file: string) => boolean = existsSync,
) => exists(path.join(remoteControlDir(resourcesPath, env), REMOTE_CONTROL_PROGRAM));

export type RunFile = (
  file: string,
  args: string[],
  options?: { timeoutMs?: number },
) => Promise<{ exitCode: number; output: string }>;

export const runFile: RunFile = (file, args, options) =>
  new Promise((resolve) => {
    const timeout = options?.timeoutMs ?? 120_000;
    execFile(file, args, { timeout, windowsHide: true }, (error, stdout, stderr) => {
      const code = error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
      resolve({ exitCode: code, output: `${stdout}${stderr}` });
    });
  });

/** The signed-in Windows user's SID, from `whoami /user` (its CSV form has no localized words). */
export const parseUserSid = (output: string) => /"(S-1-5-[\d-]+)"/.exec(output)?.[1];

/**
 * Whether this user can say Yes to UAC themselves: Administrators (S-1-5-32-544) is in their token,
 * if only for deny (UAC's filtered token). Others are asked for an administrator's password.
 */
export const parseIsAdmin = (output: string) => output.includes('S-1-5-32-544');

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

/**
 * PowerShell that starts `program --install requestFile` through UAC (ShellExecuteEx's runas) and
 * exits with its exit code, or with ERROR_CANCELLED when the person says No or the prompt times
 * out. Process.Start, not Start-Process: Start-Process rethrows the refusal as an
 * InvalidOperationException without the Win32Exception in it, leaving only a localized message.
 */
export const elevatedInstallScript = (program: string, requestFile: string) =>
  [
    'try {',
    '  $i = New-Object System.Diagnostics.ProcessStartInfo',
    `  $i.FileName = ${quote(program)}`,
    // A Windows path has no double quote: quoting it keeps one argument whatever spaces it has.
    `  $i.Arguments = ${quote(`--install "${requestFile}"`)}`,
    "  $i.Verb = 'runas'",
    '  $i.UseShellExecute = $true',
    "  $i.WindowStyle = 'Hidden'",
    '  $p = [System.Diagnostics.Process]::Start($i)',
    '  $p.WaitForExit()',
    '  exit $p.ExitCode',
    '} catch {',
    '  $e = $_.Exception',
    '  while ($e -and -not ($e -is [System.ComponentModel.Win32Exception])) { $e = $e.InnerException }',
    `  if ($e -and $e.NativeErrorCode -eq ${ERROR_CANCELLED}) { exit ${ERROR_CANCELLED} }`,
    '  exit 1',
    '}',
  ].join('\n');

export type EnableResult =
  { ok: true } | { ok: false; reason: 'denied' | 'failed' | 'not_signed_in' | 'unsupported' };

/**
 * How long the UAC prompt may stay open: someone without administrator rights may have to go and
 * find one to type the password.
 */
export const UAC_WAIT_MS = 15 * 60_000;

export interface RemoteControlSetupDeps {
  /** Who is signed in: the service accepts this user, server and gateway alone. */
  account: () => RemoteControlAccount | undefined;
  appDir: string;
  /** Who the service was turned on for, as saved with its secret. */
  pinned: () => RemoteControlAccount | undefined;
  refresh: () => Promise<RemoteControlServiceState>;
  /** Sends this machine's registration again: its metadata changed. */
  reregister: () => Promise<void>;
  run?: RunFile;
  /** Keeps what the install fixed: the pipe secret and the account it serves. */
  saveInstall: (secret: string, account: RemoteControlAccount) => void;
  secret: () => string | undefined;
}

/** Whether the service can be used as it is: this app holds its secret, for the account signed in. */
export const reusableInstall = (
  deps: Pick<RemoteControlSetupDeps, 'account' | 'pinned' | 'secret'>,
) => !!deps.secret() && sameAccount(deps.pinned(), deps.account());

/**
 * Turning remote control on and off from LobeHub. On: a service already installed for this account
 * (turned off before) just starts again, which the install let this user do without UAC; otherwise
 * the program installs itself through one UAC prompt, with a fresh pipe secret, for the account
 * signed in now. Off: the service is told it was turned off (it stays off across restarts), again
 * without UAC.
 */
export const createRemoteControlSetup = (deps: RemoteControlSetupDeps) => {
  const run = deps.run ?? runFile;

  const install = async (): Promise<EnableResult> => {
    const account = deps.account();
    if (!account) return { ok: false, reason: 'not_signed_in' };
    const sid = parseUserSid((await run('whoami.exe', ['/user', '/fo', 'csv', '/nh'])).output);
    if (!sid) return { ok: false, reason: 'failed' };
    const secret = randomBytes(32).toString('hex');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'lobehub-rc-'));
    const requestFile = path.join(dir, 'request.json');
    try {
      await writeFile(
        requestFile,
        JSON.stringify({
          appDir: deps.appDir,
          gatewayUrl: account.gatewayUrl,
          pipeSecret: secret,
          serverUrl: account.serverUrl,
          userId: account.userId,
          userSid: sid,
        }),
        { mode: 0o600 },
      );
      const { exitCode } = await run(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          elevatedInstallScript(path.join(deps.appDir, REMOTE_CONTROL_PROGRAM), requestFile),
        ],
        { timeoutMs: UAC_WAIT_MS },
      );
      if (exitCode === ERROR_CANCELLED) return { ok: false, reason: 'denied' };
      if (exitCode !== 0) return { ok: false, reason: 'failed' };
      deps.saveInstall(secret, account);
      return { ok: true };
    } finally {
      // The installer deletes the request once read; this covers a No or a failure.
      await rm(dir, { force: true, recursive: true });
    }
  };

  const settle = async (result: EnableResult) => {
    await deps.refresh();
    if (result.ok) await deps.reregister().catch(() => {});
    return result;
  };

  return {
    disable: async () => {
      await run('sc.exe', ['control', REMOTE_CONTROL_SERVICE, String(DISABLE_CONTROL)]);
      const state = await deps.refresh();
      await deps.reregister().catch(() => {});
      return state;
    },
    enable: async (): Promise<EnableResult> => {
      if (process.platform !== 'win32') return { ok: false, reason: 'unsupported' };
      const state = await deps.refresh();
      const reusable = reusableInstall(deps);
      if (state === 'running' && reusable) return settle({ ok: true });
      if (state === 'stopped' && reusable) {
        const started = await run('sc.exe', ['start', REMOTE_CONTROL_SERVICE, '--enable']);
        // 1056: already running.
        if (started.exitCode === 0 || started.exitCode === 1056) return settle({ ok: true });
      }
      // Never installed, installed for another account or Windows user, or this app lost its
      // secret: install again, for the account signed in now.
      return settle(await install());
    },
    isAdmin: async () => parseIsAdmin((await run('whoami.exe', ['/groups', '/fo', 'csv'])).output),
  };
};

export type RemoteControlSetup = ReturnType<typeof createRemoteControlSetup>;
