import { describe, expect, it } from 'vitest';

import { relayOnlySignaling } from '../relayOnly';
import type { SignalingChannel, SignalMessage } from '../signaling';

const HOST = 'a=candidate:1 1 UDP 2122317823 10.0.0.85 52184 typ host';
const REFLEXIVE =
  'a=candidate:2 1 UDP 1686109951 203.0.113.7 52184 typ srflx raddr 0.0.0.0 rport 0';
const RELAY = 'a=candidate:3 1 UDP 8388351 104.30.150.4 61576 typ relay raddr 0.0.0.0 rport 0';

const candidate = (line: string): SignalMessage => ({
  candidate: line,
  kind: 'candidate',
  mid: 'video',
});
const description = (...lines: string[]): SignalMessage => ({
  kind: 'description',
  sdp: ['v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 96', ...lines, 'a=end-of-candidates', ''].join('\r\n'),
  type: 'offer',
});

const setup = () => {
  const sent: SignalMessage[] = [];
  const received: SignalMessage[] = [];
  const remoteRelays: number[] = [];
  let deliver: (message: SignalMessage) => void = () => {};
  const wire: SignalingChannel = {
    onMessage: (listener) => {
      deliver = listener;
      return () => {
        deliver = () => {};
      };
    },
    send: (message) => sent.push(message),
  };
  const channel = relayOnlySignaling(wire, () => remoteRelays.push(1));
  const unsubscribe = channel.onMessage((message) => received.push(message));
  return {
    channel,
    deliver: (message: SignalMessage) => deliver(message),
    received,
    remoteRelays,
    sent,
    unsubscribe,
  };
};

describe('relayOnlySignaling', () => {
  it('passes only relay candidates, in both directions', () => {
    const { channel, deliver, received, sent } = setup();
    for (const line of [HOST, REFLEXIVE, RELAY]) {
      channel.send(candidate(line));
      deliver(candidate(line));
    }
    expect(sent).toEqual([candidate(RELAY)]);
    expect(received).toEqual([candidate(RELAY)]);
  });

  it('takes direct candidates out of a description and keeps the rest of it', () => {
    const { channel, deliver, received, sent } = setup();
    channel.send(description(HOST, RELAY));
    deliver(description(HOST, REFLEXIVE));
    expect(sent).toEqual([description(RELAY)]);
    expect(received).toEqual([description()]);
  });

  it('reports the other end offering a relay, whichever message carries it', () => {
    const trickled = setup();
    trickled.deliver(description(HOST));
    trickled.deliver(candidate(HOST));
    expect(trickled.remoteRelays).toHaveLength(0);
    trickled.deliver(candidate(RELAY));
    expect(trickled.remoteRelays).toHaveLength(1);

    const inDescription = setup();
    inDescription.deliver(description(RELAY));
    expect(inDescription.remoteRelays).toHaveLength(1);
  });

  it('stops delivering once unsubscribed', () => {
    const { deliver, received, unsubscribe } = setup();
    unsubscribe();
    deliver(candidate(RELAY));
    expect(received).toEqual([]);
  });
});
