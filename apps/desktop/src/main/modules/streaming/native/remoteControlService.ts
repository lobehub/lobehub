import { execFile } from 'node:child_process';

/** The Windows service LobeHub Cloud's remote control program installs when the user turns remote control on. */
export const REMOTE_CONTROL_SERVICE = 'LobeHubRemoteControl';
/** Where its publisher listens for this app, in the signed-in user's session. */
export const REMOTE_CONTROL_PIPE = String.raw`\\.\pipe\lobehub-remote-control`;

/** `missing`: never turned on (or uninstalled); `stopped`: turned off; `unknown`: not asked yet. */
export type RemoteControlServiceState = 'missing' | 'running' | 'stopped' | 'unknown';

/**
 * Reads `sc.exe query`: its STATE code and error numbers are the same in every Windows language,
 * where the words around them are not. 1060: no such service.
 */
export const parseServiceState = (output: string, exitCode: number): RemoteControlServiceState => {
  if (/\b1060\b/.test(output)) return 'missing';
  const state = /STATE\s*:\s*(\d+)/.exec(output)?.[1];
  if (state === undefined) return exitCode === 0 ? 'unknown' : 'missing';
  // 4 RUNNING; 2 START_PENDING counts as on (it is starting); the rest is off or on its way off.
  return state === '4' || state === '2' ? 'running' : 'stopped';
};

type RunFile = (file: string, args: string[]) => Promise<{ exitCode: number; output: string }>;

const runFile: RunFile = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 5000, windowsHide: true }, (error, stdout, stderr) => {
      const code = error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
      resolve({ exitCode: code, output: `${stdout}${stderr}` });
    });
  });

export const queryRemoteControlService = async (
  run: RunFile = runFile,
): Promise<RemoteControlServiceState> => {
  const { exitCode, output } = await run('sc.exe', ['query', REMOTE_CONTROL_SERVICE]);
  return parseServiceState(output, exitCode);
};

let current: RemoteControlServiceState = 'unknown';

/** The service's state as last read; device metadata and the publishing gate read it synchronously. */
export const remoteControlServiceState = () => current;

/** Reads the service's state again (at startup, and after the user turns it on or off). */
export const refreshRemoteControlService = async (
  run?: RunFile,
): Promise<RemoteControlServiceState> => {
  if (process.platform !== 'win32') return current;
  current = await queryRemoteControlService(run);
  return current;
};

/** For tests. */
export const setRemoteControlServiceState = (state: RemoteControlServiceState) => {
  current = state;
};
