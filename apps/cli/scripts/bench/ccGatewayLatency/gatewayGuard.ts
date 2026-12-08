/**
 * The bench dials the agent gateway with a token the server under test signs.
 * A gateway that belongs to another deployment cannot verify that token, so the
 * bench would send it there for nothing: a local run without
 * `AGENT_GATEWAY_URL` once fell back to the official gateway and offered it a
 * locally signed JWT. Refuse before dialing instead.
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', '0.0.0.0', 'localhost']);

const parse = (url: string | undefined) => {
  if (!url) return undefined;
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
};

const isLoopback = (url: URL) =>
  LOOPBACK_HOSTS.has(url.hostname) || url.hostname.endsWith('.localhost');

const isSecure = (url: URL) => url.protocol === 'https:' || url.protocol === 'wss:';

const defaultPort = (url: URL) => url.port || (isSecure(url) ? '443' : '80');

/**
 * Same gateway, treating every loopback name as one host, ws like http and wss
 * like https. A TLS gateway never matches a plaintext URL on the same host and
 * port: the bench puts the token in the WebSocket URL.
 */
const sameGateway = (a: URL, b: URL) =>
  isSecure(a) === isSecure(b) &&
  (isLoopback(a) && isLoopback(b) ? true : a.hostname === b.hostname) &&
  defaultPort(a) === defaultPort(b) &&
  a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '');

/**
 * Why the bench must not dial `gatewayUrl` for `serverUrl`, or `undefined`
 * when it may. `advertisedGatewayUrl` is the server's own `agentGatewayUrl`
 * (global config), the gateway its tokens are meant for.
 */
export const gatewayMismatch = ({
  advertisedGatewayUrl,
  gatewayUrl,
  serverUrl,
}: {
  advertisedGatewayUrl?: string;
  gatewayUrl: string;
  serverUrl: string;
}): string | undefined => {
  const gateway = parse(gatewayUrl);
  if (!gateway) return `Agent gateway URL "${gatewayUrl}" is not a URL`;

  const advertised = parse(advertisedGatewayUrl);
  if (advertised) {
    if (sameGateway(advertised, gateway)) return undefined;
    return `The server streams through ${advertisedGatewayUrl}, but the bench would dial ${gatewayUrl}; export AGENT_GATEWAY_URL=${advertisedGatewayUrl}`;
  }

  // A server that does not say: at least never take a local server's token off
  // the machine.
  const server = parse(serverUrl);
  if (server && isLoopback(server) && !isLoopback(gateway))
    return `The server ${serverUrl} is local, but the bench would dial the agent gateway ${gatewayUrl}; export AGENT_GATEWAY_URL to the local agent gateway`;
  return undefined;
};
