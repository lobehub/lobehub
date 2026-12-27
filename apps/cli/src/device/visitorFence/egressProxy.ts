import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';

import { validateSsrfAddress } from '@lobechat/ssrf-safe-fetch';

/** Ports no visitor needs, and that would let one send mail from the machine's address. */
const CLOSED_PORTS: ReadonlySet<number> = new Set([25, 465, 587]);

const CONNECT_TIMEOUT_MS = 15_000;
const REFUSAL = 'This address is not reachable from a visitor session.\n';

export interface EgressProxy {
  close: () => void;
  port: number;
}

/**
 * Resolves a destination to the public address to connect to. Every answer has
 * to be public: a name that also points inside the machine's network is refused
 * instead of being raced. The caller connects to the returned address, so a
 * second lookup cannot give another answer.
 */
const resolvePublicAddress = async (hostname: string, port: number): Promise<string> => {
  if (!Number.isInteger(port) || port < 1 || port > 65_535 || CLOSED_PORTS.has(port))
    throw new Error('port');
  const host = hostname.replaceAll(/^\[|\]$/g, '');
  const addresses = net.isIP(host)
    ? [host]
    : (await dns.lookup(host, { all: true })).map((item) => item.address);
  if (addresses.length === 0) throw new Error('lookup');
  for (const address of addresses) {
    const blocked = validateSsrfAddress(
      address,
      { allowIPAddressList: [], allowPrivateIPAddress: false },
      host,
    );
    if (blocked) throw blocked;
  }
  return addresses.find((address) => net.isIPv4(address)) ?? addresses[0];
};

const parseAuthority = (authority: string | undefined): [string, number] => {
  const url = new URL(`http://${authority}`);
  // `new URL` drops the scheme's own default port.
  return [url.hostname, Number(url.port || 80)];
};

/**
 * The only way out of the visitor fence: an HTTP proxy on this machine's
 * loopback that connects to public addresses and nothing else. The machine's
 * metadata service, its private network and everything listening on it stay
 * out of reach, whatever name a visitor gives them.
 */
export const startEgressProxy = async (): Promise<EgressProxy> => {
  const server = http.createServer(async (request, response) => {
    const refuse = () => {
      if (!response.headersSent) response.writeHead(403, { 'content-type': 'text/plain' });
      response.end(REFUSAL);
    };
    try {
      const url = new URL(request.url ?? '');
      if (url.protocol !== 'http:') return refuse();
      const address = await resolvePublicAddress(url.hostname, Number(url.port || 80));
      const headers = { ...request.headers };
      for (const name of ['proxy-authorization', 'proxy-connection']) delete headers[name];
      const upstream = http.request(
        {
          headers: { ...headers, host: url.host },
          host: address,
          method: request.method,
          path: `${url.pathname}${url.search}`,
          port: Number(url.port || 80),
          timeout: CONNECT_TIMEOUT_MS,
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      upstream.on('error', () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
      response.on('close', () => upstream.destroy());
      request.pipe(upstream);
    } catch {
      refuse();
    }
  });

  server.on('connect', async (request, socket: net.Socket, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    try {
      const [hostname, port] = parseAuthority(request.url);
      const address = await resolvePublicAddress(hostname, port);
      const upstream = net.connect({ host: address, port, timeout: CONNECT_TIMEOUT_MS });
      upstream.on('timeout', () => upstream.destroy());
      upstream.on('error', () => socket.destroy());
      socket.on('close', () => upstream.destroy());
      upstream.on('close', () => socket.destroy());
      upstream.once('connect', () => {
        upstream.setTimeout(0);
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
    } catch {
      socket.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\n${REFUSAL}`);
    }
  });
  server.on('clientError', (_error, socket) => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  // A finished CLI must not be held open by an idle proxy.
  server.unref();
  return {
    close: () => {
      server.closeAllConnections();
      server.close();
    },
    port: (server.address() as net.AddressInfo).port,
  };
};
