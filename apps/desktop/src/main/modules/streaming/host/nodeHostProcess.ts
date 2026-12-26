import { fork } from 'node:child_process';

import type { HostHandle } from '../sessions/sessionManager';
import type { HostEvent } from './hostCommands';

/**
 * Forks one stream host as a Node child of the stream host daemon (which itself runs the app's
 * binary as Node). The child inherits the daemon's environment, so it resolves the app shell's
 * native modules and counts against the same macOS permissions.
 */
export const forkNodeStreamHost = (
  scriptPath: string,
  log: (level: 'info' | 'warn', message: string) => void,
): HostHandle => {
  const child = fork(scriptPath, [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  child.stdout?.on('data', (chunk) => log('info', String(chunk).trimEnd()));
  child.stderr?.on('data', (chunk) => log('warn', String(chunk).trimEnd()));
  let exited = false;
  child.once('exit', (code) => {
    exited = true;
    log('info', `stream host exited with ${code}`);
  });
  return {
    kill: () => child.kill(),
    onEvent: (listener) => {
      child.on('message', (event) => listener(event as HostEvent));
      child.once('exit', (code) => listener({ code: code ?? 1, type: 'exited' }));
    },
    send: (command) => {
      if (!exited && child.connected) child.send(command);
    },
  };
};
