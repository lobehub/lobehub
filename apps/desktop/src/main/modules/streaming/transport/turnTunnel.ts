import { createSocket, type Socket } from 'node:dgram';
import { isIP } from 'node:net';
import { connect, type TLSSocket } from 'node:tls';

import type { IceServer } from 'node-datachannel';

import { type IceServerInput, toRtcIceServers } from './iceServers';

const LOOPBACK = '127.0.0.1';

// RFC 8656 §12.4: stream transports pad ChannelData to four bytes. STUN lengths
// exclude the 20-byte header and already include all attribute padding.
export const turnFrame = (data: Buffer) => {
  if (data.length < 4) return;
  const channel = (data[0] & 0xc0) === 0x40;
  const length = data.readUInt16BE(2) + (channel ? 4 : 20);
  return { length, padded: (length + 3) & ~3 };
};

/** Keep the TURN allocation on its own socket. A separate UDP forwarder allowed
 * allocations that failed in libjuice on Macs running Surge. */
const bindTunnel = async (endpoint: IceServer) => {
  const socket = createSocket('udp4');
  let udp: Socket | undefined;
  let udpReady = false;
  let stream: TLSSocket | undefined;
  let clientPort: number | undefined;
  let pending = Buffer.alloc(0);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    stream?.destroy();
    udp?.close();
    socket.close();
  };
  const port = await new Promise<number>((resolve) => {
    socket.on('error', () => {
      close();
      resolve(0);
    });
    socket.bind(0, LOOPBACK, () => resolve(socket.address().port));
  });
  if (!port) return;

  socket.on('message', (packet, sender) => {
    if (closed || sender.address !== LOOPBACK) return;
    const frame = turnFrame(packet);
    if (!frame || packet.length < frame.length || packet.length > frame.padded) return;
    if (clientPort === undefined) {
      // Only a STUN Allocate request can start the tunnel.
      if (
        packet.length < 20 ||
        packet.readUInt16BE() !== 3 ||
        packet.readUInt32BE(4) !== 0x2112a442
      )
        return;
      clientPort = sender.port;
      if (endpoint.relayType === 'TurnUdp') {
        const upstream = createSocket('udp4');
        udp = upstream;
        upstream.on('error', close);
        upstream.on('message', (data) => {
          if (!closed) socket.send(data, sender.port, LOOPBACK);
        });
        upstream.connect(endpoint.port, endpoint.hostname, () => {
          if (closed) return;
          udpReady = true;
          upstream.send(packet);
        });
        return;
      }
      stream = connect({
        host: endpoint.hostname,
        port: endpoint.port,
        servername: isIP(endpoint.hostname) ? undefined : endpoint.hostname,
      });
      stream.on('error', (error: NodeJS.ErrnoException) => {
        console.warn('[streamHost] TURN TLS failed', error.code);
        close();
      });
      stream.on('close', close);
      stream.on('data', (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        while (!closed) {
          const next = turnFrame(pending);
          if (!next || pending.length < next.padded) break;
          socket.send(pending.subarray(0, next.length), sender.port, LOOPBACK);
          pending = pending.subarray(next.padded);
        }
      });
    }
    if (sender.port !== clientPort) return;
    if (udpReady) udp?.send(packet);
    // Bound latency and memory if the upstream stops reading.
    if (!stream || stream.writableLength > 512 * 1024) return;
    stream.write(packet);
    if (packet.length < frame.padded) stream.write(Buffer.alloc(frame.padded - packet.length));
  });

  return {
    close,
    server: {
      credential: endpoint.password,
      urls: 'turn:' + LOOPBACK + ':' + port,
      username: endpoint.username,
    },
  };
};

/** Prefer TLS on 443 where available. libdatachannel shuffles the ICE list and
 * only uses two TURN endpoints. Duplicate UDP URLs can crowd out the TLS tunnel. */
export const prepareTurn = async (servers: IceServerInput[]) => {
  const endpoints = toRtcIceServers(servers).filter(({ port }) => port > 0 && port <= 65535);
  const tls = endpoints.filter((entry) => entry.relayType === 'TurnTls');
  const selected = [
    tls.find(({ port }) => port === 443) ?? tls[0],
    endpoints.find((entry) => entry.relayType === 'TurnUdp'),
  ];
  const tunnels = await Promise.all(
    selected.filter((entry) => entry !== undefined).map(bindTunnel),
  );
  const relays = tunnels.flatMap((tunnel) => (tunnel ? [tunnel.server] : []));
  const stun = servers.flatMap(({ urls }) => [urls].flat().filter((url) => /^stun:/i.test(url)));
  return {
    close: () => tunnels.forEach((tunnel) => tunnel?.close()),
    servers: relays.length ? [...relays, ...stun.map((urls) => ({ urls }))] : servers,
  };
};
