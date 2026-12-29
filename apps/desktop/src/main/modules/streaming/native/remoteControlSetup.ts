import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { REMOTE_CONTROL_SERVICE, type RemoteControlServiceState } from './remoteControlService';

/** Windows' ERROR_CANCELLED: the person said No to the UAC prompt (or closed it). */
export const ERROR_CANCELLED = 1223;
/** The service's own control code for "turned off by the user" (apps/remote-control-win, Install.h). */
export const DISABLE_CONTROL = 128;
/** Overrides where lobehub-remote-control.exe is, for development builds. */
export const REMOTE_CONTROL_DIR_ENV = 'LOBEHUB_REMOTE_CONTROL_DIR';
export const REMOTE_CONTROL_PROGRAM = 'lobehub-remote-control.exe';

/** The folder LobeHub ships the program in; the service also takes publisher updates from it. */
export const remoteControlDir = (resourcesPath: string, env: NodeJS.ProcessEnv = process.env) =>
  env[REMOTE_CONTROL_DIR_ENV] || path.join(resourcesPath, 'remote-control');

export type RunFile = (
  file: string,
  args: string[],
) => Promise<{ exitCode: number; output: string }>;

export const runFile: RunFile = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 120_000, windowsHide: true }, (error, stdout, stderr) => {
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
 * exits with its exit code, or with ERROR_CANCELLED when the person says No.
 */
export const elevatedInstallScript = (program: string, requestFile: string) =>
  [
    'try {',
    `  $p = Start-Process -FilePath ${quote(program)} -ArgumentList @('--install', ${quote(requestFile)}) -Verb RunAs -Wait -PassThru -WindowStyle Hidden`,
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

export interface RemoteControlSetupDeps {
  /** Who is signed in: the service accepts this user and server alone. */
  account: () => { gatewayUrl: string; serverUrl: string; userId: string } | undefined;
  appDir: string;
  refresh: () => Promise<RemoteControlServiceState>;
  /** Sends this machine's registration again: its metadata changed. */
  reregister: () => Promise<void>;
  run?: RunFile;
  saveSecret: (secret: string) => void;
  secret: () => string | undefined;
}

/**
 * Turning remote control on and off from LobeHub. On: a service already installed (turned off
 * before) just starts again, which the install let this user do without UAC; otherwise the program
 * installs itself through one UAC prompt, with a fresh pipe secret. Off: the service is told it was
 * turned off (it stays off across restarts), again without UAC.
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
      const { exitCode } = await run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        elevatedInstallScript(path.join(deps.appDir, REMOTE_CONTROL_PROGRAM), requestFile),
      ]);
      if (exitCode === ERROR_CANCELLED) return { ok: false, reason: 'denied' };
      if (exitCode !== 0) return { ok: false, reason: 'failed' };
      deps.saveSecret(secret);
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
      if (state === 'running' && deps.secret()) return settle({ ok: true });
      if (state === 'stopped' && deps.secret()) {
        const started = await run('sc.exe', ['start', REMOTE_CONTROL_SERVICE, '--enable']);
        // 1056: already running.
        if (started.exitCode === 0 || started.exitCode === 1056) return settle({ ok: true });
      }
      // Never installed, installed for someone else, or this app lost its secret: install again.
      return settle(await install());
    },
    isAdmin: async () => parseIsAdmin((await run('whoami.exe', ['/groups', '/fo', 'csv'])).output),
  };
};

export type RemoteControlSetup = ReturnType<typeof createRemoteControlSetup>;
