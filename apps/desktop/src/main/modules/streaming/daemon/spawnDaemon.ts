import { spawn } from 'node:child_process';

import { SHELL_NODE_MODULES_ENV, STREAM_TOOLS_DIR_ENV } from '../host/shellModules';
import { STREAM_DAEMON_USER_DATA_ENV, STREAM_DAEMON_VERSION_ENV } from './env';

/**
 * Which daemon counts as this app's: the bundle path changes with a core update, the shell version
 * with an update that replaces the app (same path, new code). Any other daemon is retired.
 */
export const daemonIdentity = (shellVersion: string, script: string) => `${shellVersion} ${script}`;

export interface SpawnDaemonOptions {
  /** The app shell's node_modules, for a packaged core that lives outside the shell. */
  shellNodeModules?: string;
  toolsDir: string;
  userDataDir: string;
  version: string;
}

/**
 * Starts the stream host daemon from `script`: the running binary as Node, detached into its own
 * process group so it outlives the app. macOS still counts its screen capture against the app,
 * since the app started it.
 */
export const spawnStreamDaemon = (
  script: string,
  options: SpawnDaemonOptions,
  log: (message: string) => void,
) => {
  const child = spawn(process.execPath, [script], {
    detached: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      [STREAM_DAEMON_USER_DATA_ENV]: options.userDataDir,
      [STREAM_DAEMON_VERSION_ENV]: options.version,
      [STREAM_TOOLS_DIR_ENV]: options.toolsDir,
      ...(options.shellNodeModules && { [SHELL_NODE_MODULES_ENV]: options.shellNodeModules }),
    },
    stdio: 'ignore',
  });
  child.on('error', (error) => log(`stream host daemon failed to start: ${error.message}`));
  child.unref();
};
