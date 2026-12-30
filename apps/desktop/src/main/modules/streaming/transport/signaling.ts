import type { DescriptionType } from 'node-datachannel';

export type SignalMessage =
  | { kind: 'description'; sdp: string; type: DescriptionType }
  | { candidate: string; kind: 'candidate'; mid: string };

/** How a session reaches its peer before the P2P connection exists: Device Gateway in production. */
export interface SignalingChannel {
  onMessage: (listener: (message: SignalMessage) => void) => () => void;
  send: (message: SignalMessage) => void;
}

/** Two connected channels in one process, delivering asynchronously like a network would. */
export const createLoopbackSignaling = (): [SignalingChannel, SignalingChannel] => {
  const listeners: [Set<(message: SignalMessage) => void>, Set<(message: SignalMessage) => void>] =
    [new Set(), new Set()];
  const side = (own: 0 | 1): SignalingChannel => ({
    onMessage: (listener) => {
      listeners[own].add(listener);
      return () => listeners[own].delete(listener);
    },
    send: (message) => {
      setImmediate(() => {
        for (const listener of listeners[own === 0 ? 1 : 0]) listener(message);
      });
    },
  });
  return [side(0), side(1)];
};
