import { spawn } from 'node:child_process';
import path from 'node:path';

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
  options: { socket: string; version: string },
  log: (message: string) => void,
) => {
  const child = spawn(binary, ['--socket', options.socket, '--version', options.version], {
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', (error) => log(`native streaming helper failed to start: ${error.message}`));
  child.unref();
  return child;
};
