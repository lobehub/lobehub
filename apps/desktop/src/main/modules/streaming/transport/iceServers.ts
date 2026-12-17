import type { IceServer } from 'node-datachannel';

/** The WebRTC `RTCIceServer` shape, as Cloudflare's generate-ice-servers API returns it. */
export interface IceServerInput {
  credential?: string;
  urls: string | string[];
  username?: string;
}

const DEFAULT_PORTS = { stun: 3478, turn: 3478, turns: 5349 } as const;

/**
 * Converts WebRTC ICE server entries to libdatachannel's structured form. The structured form keeps
 * credentials out of URL parsing (Cloudflare credentials contain `/`, `+` and `=`).
 *
 * FIXME: relayed sessions do not work yet, so only peers that can connect directly stream.
 * - libjuice (node-datachannel's ICE backend) skips TURN over TCP and TLS, so networks that block
 *   UDP get no relay.
 * - Against Cloudflare TURN over UDP, libjuice's authenticated Allocate was rejected
 *   (`TURN authentication failed`) on two Macs running Surge, while Chromium, a minimal hand-written
 *   TURN client, and libjuice behind a local UDP forwarder all allocated with the same credentials.
 *   Root cause not found; re-test on a network without Surge first.
 * Options: libdatachannel's libnice backend (TCP/TLS TURN), or a local TLS tunnel to `turns:`.
 */
export const toRtcIceServers = (servers: IceServerInput[]): IceServer[] => {
  const out: IceServer[] = [];
  for (const server of servers) {
    for (const url of [server.urls].flat()) {
      const match = /^(stuns?|turns?):([^:?]+)(?::(\d+))?(?:\?transport=(udp|tcp))?$/i.exec(url);
      if (!match) continue;
      const scheme = match[1].toLowerCase() as 'stun' | 'stuns' | 'turn' | 'turns';
      if (scheme === 'stuns') continue;
      const port = match[3] ? Number(match[3]) : DEFAULT_PORTS[scheme];
      if (scheme === 'stun') {
        out.push({ hostname: match[2], port });
        continue;
      }
      out.push({
        hostname: match[2],
        password: server.credential,
        port,
        relayType:
          scheme === 'turns'
            ? 'TurnTls'
            : match[4]?.toLowerCase() === 'tcp'
              ? 'TurnTcp'
              : 'TurnUdp',
        username: server.username,
      });
    }
  }
  return out;
};
