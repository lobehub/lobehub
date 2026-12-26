import path from 'node:path';

import { app, utilityProcess } from 'electron';

import { mainDir } from '@/const/dir';
import { createLogger } from '@/utils/logger';

import type { HostHandle } from '../sessions/sessionManager';
import type { HostEvent } from './hostCommands';
import { SHELL_NODE_MODULES_ENV, STREAM_TOOLS_DIR_ENV } from './shellModules';

const logger = createLogger('streaming:host');

/** Forks one stream host utility process (built separately to dist/streamHost). */
export const forkStreamHost = (): HostHandle => {
  const child = utilityProcess.fork(path.join(mainDir, '../streamHost/streamHost.js'), [], {
    env: {
      ...process.env,
      [STREAM_TOOLS_DIR_ENV]: path.join(app.getPath('userData'), 'streaming-tools'),
      ...(app.isPackaged && {
        [SHELL_NODE_MODULES_ENV]: path.join(app.getAppPath(), 'node_modules'),
      }),
    },
    serviceName: 'LobeHub Stream Host',
    // A packaged app has no terminal to inherit: what the host prints only survives in the main log.
    stdio: 'pipe',
  });
  child.stdout?.on('data', (chunk) => logger.info(String(chunk).trimEnd()));
  child.stderr?.on('data', (chunk) => logger.warn(String(chunk).trimEnd()));
  let exited = false;
  child.once('exit', (code) => {
    exited = true;
    logger.info(`stream host exited with ${code}`);
  });
  return {
    kill: () => child.kill(),
    onEvent: (listener) => {
      child.on('message', (event: HostEvent) => listener(event));
      child.once('exit', (code) => listener({ code, type: 'exited' }));
    },
    send: (command, transfer) => {
      if (!exited) child.postMessage(command, transfer);
    },
  };
};
