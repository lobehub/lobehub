import type { SignalingChannel, SignalMessage } from './signaling';

const isCandidate = (line: string) => line.includes('candidate:');
const isRelay = (line: string) => / typ relay\b/.test(line);

const withoutDirect = (message: SignalMessage): SignalMessage | undefined => {
  if (message.kind === 'candidate')
    return isCandidate(message.candidate) && !isRelay(message.candidate) ? undefined : message;
  const lines = message.sdp.split(/\r?\n/);
  return {
    ...message,
    sdp: lines.filter((line) => !isCandidate(line) || isRelay(line)).join('\r\n'),
  };
};

const offersRelay = (message: SignalMessage) => {
  const lines = message.kind === 'candidate' ? [message.candidate] : message.sdp.split('\n');
  return lines.some((line) => isCandidate(line) && isRelay(line));
};

/**
 * Signaling that lets two peers meet only through TURN: neither end learns a direct address of the
 * other. `iceTransportPolicy: 'relay'` is not enough, because it only hides our own candidates:
 * libjuice still probes every remote one from its host sockets and connects directly. As each TURN
 * server then admits only the other's relay, both ends need an allocation to connect.
 */
export const relayOnlySignaling = (
  signaling: SignalingChannel,
  onRemoteRelay?: () => void,
): SignalingChannel => ({
  onMessage: (listener) =>
    signaling.onMessage((message) => {
      if (offersRelay(message)) onRemoteRelay?.();
      const relayed = withoutDirect(message);
      if (relayed) listener(relayed);
    }),
  send: (message) => {
    const relayed = withoutDirect(message);
    if (relayed) signaling.send(relayed);
  },
});
