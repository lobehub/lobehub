import type { ConnectionStatus } from './types';

export interface ConnectionStatusSource {
  readonly connectionStatus: ConnectionStatus;
  off: (event: 'status_changed', listener: (status: ConnectionStatus) => void) => unknown;
  on: (event: 'status_changed', listener: (status: ConnectionStatus) => void) => unknown;
}

/**
 * A signal that aborts once `client` stops being connected, for work a request
 * delivered on that connection: its response is sent on the same socket, and a
 * socket that is not open drops it. Call `dispose` when the work ends.
 */
export function watchConnectionLoss(client: ConnectionStatusSource): {
  dispose: () => void;
  signal: AbortSignal;
} {
  const controller = new AbortController();
  const lost = () => controller.abort(new Error('The device gateway connection was lost'));
  if (client.connectionStatus !== 'connected') {
    lost();
    return { dispose: () => {}, signal: controller.signal };
  }
  const listener = (status: ConnectionStatus) => {
    if (status === 'connected') return;
    client.off('status_changed', listener);
    lost();
  };
  client.on('status_changed', listener);
  return { dispose: () => client.off('status_changed', listener), signal: controller.signal };
}
