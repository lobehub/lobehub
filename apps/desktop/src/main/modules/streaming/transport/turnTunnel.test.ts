import { createSocket } from 'node:dgram';
import { once } from 'node:events';

import { expect, it } from 'vitest';

import { toRtcIceServers } from './iceServers';
import { prepareTurn, turnFrame } from './turnTunnel';

it('distinguishes STUN headers from padded TURN ChannelData on a stream', () => {
  expect(turnFrame(Buffer.from('400100', 'hex'))).toBeUndefined();
  expect(turnFrame(Buffer.from('40010005', 'hex'))).toEqual({ length: 9, padded: 12 });
  expect(turnFrame(Buffer.from('01030008', 'hex'))).toEqual({ length: 28, padded: 28 });
});

it('keeps the native ICE socket separate from the upstream UDP allocation and forwards replies', async () => {
  const upstream = createSocket('udp4');
  const peer = createSocket('udp4');
  upstream.bind(0, '127.0.0.1');
  await once(upstream, 'listening');
  const tunnel = await prepareTurn([{ urls: 'turn:127.0.0.1:' + upstream.address().port }]);
  try {
    const [endpoint] = toRtcIceServers(tunnel.servers);
    const allocate = Buffer.from('000300002112a442010203040506070809101112', 'hex');
    const request = once(upstream, 'message');
    peer.send(allocate, endpoint.port, endpoint.hostname);
    const [data, remote] = await request;
    expect(remote.port).not.toBe(peer.address().port);
    expect(data).toEqual(allocate);
    const response = once(peer, 'message');
    upstream.send(Buffer.from('reply'), remote.port, remote.address);
    const [reply, source] = await response;
    expect(reply.toString()).toBe('reply');
    expect(source.port).toBe(endpoint.port);
  } finally {
    tunnel.close();
    peer.close();
    upstream.close();
  }
});
