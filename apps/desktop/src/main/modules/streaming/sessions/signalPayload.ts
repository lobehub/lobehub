import type { StreamSignalKind } from '@lobechat/device-gateway-client';

import type { SignalMessage } from '../transport/signaling';

/** A session's SDP and ICE messages as Device Gateway stream signals. */
export const toStreamSignal = (
  message: SignalMessage,
): { kind: StreamSignalKind; payload: unknown } =>
  message.kind === 'description'
    ? {
        kind: message.type === 'offer' ? 'offer' : 'answer',
        payload: { sdp: message.sdp, type: message.type },
      }
    : { kind: 'candidate', payload: { candidate: message.candidate, mid: message.mid } };

/** The inverse, validating the payload the peer sent through the gateway. */
export const fromStreamSignal = (kind: string, payload: unknown): SignalMessage | undefined => {
  if (typeof payload !== 'object' || payload === null) return undefined;
  if (kind === 'offer' || kind === 'answer') {
    if (!('sdp' in payload) || typeof payload.sdp !== 'string') return undefined;
    return { kind: 'description', sdp: payload.sdp, type: kind };
  }
  if (kind === 'candidate') {
    if (!('candidate' in payload) || typeof payload.candidate !== 'string') return undefined;
    if (!('mid' in payload) || typeof payload.mid !== 'string') return undefined;
    return { candidate: payload.candidate, kind: 'candidate', mid: payload.mid };
  }
  return undefined;
};
