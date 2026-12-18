import path from 'node:path';

import { utilityProcess } from 'electron';

import { mainDir } from '@/const/dir';
import { createLogger } from '@/utils/logger';

import type { HostHandle } from '../sessions/sessionManager';
import type { HostEvent } from './hostCommands';

const logger = createLogger('streaming:host');

/** Forks one stream host utility process (built separately to dist/streamHost). */
export const forkStreamHost = (): HostHandle => {
  const child = utilityProcess.fork(path.join(mainDir, '../streamHost/streamHost.js'), [], {
    serviceName: 'LobeHub Stream Host',
    stdio: 'inherit',
  });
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
