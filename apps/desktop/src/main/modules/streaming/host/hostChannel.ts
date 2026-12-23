import type { MessagePortMain } from 'electron';

import type { HostCommand, HostEvent } from './hostCommands';

/** The stream host's link to whoever started it. */
export interface HostChannel {
  onCommand: (listener: (command: HostCommand, ports: MessagePortMain[]) => void) => void;
  post: (event: HostEvent) => void;
}

interface ParentProcess {
  on: (event: 'disconnect' | 'message', listener: (message?: unknown) => void) => unknown;
  parentPort?: {
    on: (
      event: 'message',
      listener: (event: { data: unknown; ports: MessagePortMain[] }) => void,
    ) => unknown;
    postMessage: (message: unknown) => void;
  };
  send?: (message: unknown) => boolean;
}

/**
 * The channel to the process that started this stream host: Electron's `parentPort` when the app
 * forked it as a utility process, Node's IPC channel when the stream host daemon forked it with
 * `child_process.fork`. A forked host outlives a parent that dies, so it ends with the channel.
 */
export const parentChannel = (
  proc: ParentProcess = process as unknown as ParentProcess,
  exit: (code: number) => void = (code) => process.exit(code),
): HostChannel => {
  const port = proc.parentPort;
  if (port) {
    return {
      onCommand: (listener) =>
        port.on('message', (event) => listener(event.data as HostCommand, event.ports)),
      post: (event) => port.postMessage(event),
    };
  }
  const send = proc.send?.bind(proc);
  if (!send) throw new Error('stream host started without a parent channel');
  proc.on('disconnect', () => exit(0));
  return {
    onCommand: (listener) => proc.on('message', (message) => listener(message as HostCommand, [])),
    post: (event) => {
      send(event);
    },
  };
};
