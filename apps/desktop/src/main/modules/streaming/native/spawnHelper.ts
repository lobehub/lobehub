import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

/** Past this, the helper's next start moves its log aside (one older copy is kept). */
const HELPER_LOG_LIMIT = 5 * 1024 * 1024;

/**
 * Where the helper's own log goes, beside LobeHub's main.log (~/Library/Logs/LobeHub): sessions it
 * opened, connected and ended, with the code each ended with. The helper outlives the app, so it
 * writes there itself rather than through the app. Over `limit` it starts over, keeping `.1`.
 */
export const prepareHelperLog = (logsDir: string, limit = HELPER_LOG_LIMIT) => {
  mkdirSync(logsDir, { recursive: true });
  const logFile = path.join(logsDir, 'stream-helper.log');
  if (existsSync(logFile) && statSync(logFile).size > limit) renameSync(logFile, `${logFile}.1`);
  return logFile;
};

/** Overrides where the helper binary is, for development builds (apps/stream-mac/.build/…). */
export const NATIVE_HELPER_PATH_ENV = 'LOBEHUB_STREAM_HELPER';

/** The helper bundled with the app: LobeHub.app/Contents/Helpers/LobeHub Stream.app. */
export const nativeHelperPath = (resourcesPath: string, env: NodeJS.ProcessEnv = process.env) =>
  env[NATIVE_HELPER_PATH_ENV] ||
  path.join(
    resourcesPath,
    '..',
    'Helpers',
    'LobeHub Stream.app',
    'Contents',
    'MacOS',
    'LobeHub Stream',
  );

/** Overrides where the native viewer app is, for development builds. */
export const NATIVE_VIEWER_PATH_ENV = 'LOBEHUB_REMOTE_APP';

/** The native viewer bundled with the app: LobeHub.app/Contents/Helpers/LobeHub Remote.app. */
export const nativeViewerAppPath = (resourcesPath: string, env: NodeJS.ProcessEnv = process.env) =>
  env[NATIVE_VIEWER_PATH_ENV] || path.join(resourcesPath, '..', 'Helpers', 'LobeHub Remote.app');

/**
 * LobeHub Remote as this build ships it: the bundled app on macOS, or undefined on another
 * platform and in a build without it.
 */
export const bundledRemoteApp = (
  resourcesPath: string | undefined,
  options: { exists?: (target: string) => boolean; platform?: NodeJS.Platform } = {},
) => {
  const { exists = existsSync, platform = process.platform } = options;
  if (platform !== 'darwin' || !resourcesPath) return undefined;
  const remoteApp = nativeViewerAppPath(resourcesPath);
  return exists(remoteApp) ? remoteApp : undefined;
};

/** `open` arguments for a new instance of the native viewer showing one remote Mac. */
export const nativeViewerOpenArgs = (options: {
  app: string;
  deviceId: string;
  name: string;
  relayOnly?: boolean;
  socket: string;
  /** A Simulator of that Mac to show first. */
  udid?: string;
}) => [
  '-n',
  options.app,
  '--args',
  '--device',
  options.deviceId,
  '--socket',
  options.socket,
  '--name',
  options.name,
  ...(options.relayOnly ? ['--relay-only'] : []),
  ...(options.udid ? ['--udid', options.udid] : []),
];

/** Opens the native viewer through LaunchServices, so it is its own app in the Dock and ⌘Tab. */
export const openNativeViewer = (args: string[], log: (message: string) => void) => {
  const child = spawn('open', args, { detached: true, stdio: 'ignore' });
  child.on('error', (error) => log(`native viewer failed to open: ${error.message}`));
  child.unref();
};

/**
 * Starts the native streaming helper detached into its own process group, so it outlives an app
 * restart (an update, a relaunch). It listens on `socket` and exits on its own when the app says
 * stop, when the app does not come back in time, or when it is retired.
 */
export const spawnNativeHelper = (
  binary: string,
  options: { logFile?: string; socket: string; version: string },
  log: (message: string) => void,
) => {
  let output: number | 'ignore' = 'ignore';
  if (options.logFile) {
    try {
      output = openSync(options.logFile, 'a');
    } catch (error) {
      log(`native streaming helper log not opened: ${(error as Error).message}`);
    }
  }
  const child = spawn(binary, ['--socket', options.socket, '--version', options.version], {
    detached: true,
    stdio: ['ignore', output, output],
  });
  // The helper holds its own copy of the file.
  if (typeof output === 'number') closeSync(output);
  child.on('error', (error) => log(`native streaming helper failed to start: ${error.message}`));
  child.unref();
  return child;
};
