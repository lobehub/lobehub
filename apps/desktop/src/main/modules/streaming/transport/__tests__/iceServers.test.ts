import { describe, expect, it } from 'vitest';

import { toRtcIceServers } from '../iceServers';

describe('toRtcIceServers', () => {
  it('converts the Cloudflare TURN response shape', () => {
    expect(
      toRtcIceServers([
        {
          credential: 'p/a+s=',
          urls: [
            'stun:stun.cloudflare.com:3478',
            'turn:turn.cloudflare.com:3478?transport=udp',
            'turn:turn.cloudflare.com:3478?transport=tcp',
            'turns:turn.cloudflare.com:5349?transport=tcp',
          ],
          username: 'user',
        },
      ]),
    ).toEqual([
      { hostname: 'stun.cloudflare.com', port: 3478 },
      {
        hostname: 'turn.cloudflare.com',
        password: 'p/a+s=',
        port: 3478,
        relayType: 'TurnUdp',
        username: 'user',
      },
      {
        hostname: 'turn.cloudflare.com',
        password: 'p/a+s=',
        port: 3478,
        relayType: 'TurnTcp',
        username: 'user',
      },
      {
        hostname: 'turn.cloudflare.com',
        password: 'p/a+s=',
        port: 5349,
        relayType: 'TurnTls',
        username: 'user',
      },
    ]);
  });

  it('defaults ports and skips URLs it cannot use', () => {
    expect(toRtcIceServers([{ urls: 'stun:stun.example.com' }, { urls: 'https://nope' }])).toEqual([
      { hostname: 'stun.example.com', port: 3478 },
    ]);
    expect(
      toRtcIceServers([{ credential: 'c', urls: 'turns:relay.example.com', username: 'u' }]),
    ).toEqual([
      {
        hostname: 'relay.example.com',
        password: 'c',
        port: 5349,
        relayType: 'TurnTls',
        username: 'u',
      },
    ]);
  });
});
