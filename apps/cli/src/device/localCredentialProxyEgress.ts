import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

import type { AgentRunLocalProxyEgress, AgentRunLocalProxyEgressProtocol } from '@lobechat/types';
import { type Dispatcher, fetch as undiciFetch, ProxyAgent, Socks5ProxyAgent } from 'undici';

const ALLOWED_PROTOCOLS = new Set<AgentRunLocalProxyEgressProtocol>([
  'http',
  'https',
  'socks5',
  'socks5h',
]);
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const MAX_HOST_LENGTH = 255;
const MAX_CREDENTIAL_LENGTH = 512;

const INTERNAL_NETWORKS = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  INTERNAL_NETWORKS.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
] as const) {
  INTERNAL_NETWORKS.addSubnet(network, prefix, 'ipv6');
}

const stripBrackets = (host: string) => host.replaceAll(/^\[|\]$/g, '');

export const isPrivateOrLoopbackHost = (host: string): boolean => {
  const bare = stripBrackets(host);
  const family = isIP(bare);
  if (family === 0) return bare.toLowerCase() === 'localhost';
  if (family === 4) return INTERNAL_NETWORKS.check(bare, 'ipv4');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare)?.[1];
  return mapped ? INTERNAL_NETWORKS.check(mapped, 'ipv4') : INTERNAL_NETWORKS.check(bare, 'ipv6');
};

export interface ValidatedEgressProxy {
  host: string;
  password?: string;
  port: number;
  protocol: AgentRunLocalProxyEgressProtocol;
  username?: string;
}

/**
 * Validates an optional account-scoped `egressProxy` received from LobeHub.
 * Throws a safe message that never echoes proxy credentials.
 */
export function parseLocalProxyEgress(
  value: unknown,
  label: string,
): ValidatedEgressProxy | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(
      `The ${label} credential LobeHub sent for this run has an invalid egress proxy.`,
    );
  }
  const raw = value as Record<string, unknown>;
  const protocol = typeof raw.protocol === 'string' ? raw.protocol.trim().toLowerCase() : '';
  if (!ALLOWED_PROTOCOLS.has(protocol as AgentRunLocalProxyEgressProtocol)) {
    throw new Error(
      `The ${label} credential LobeHub sent for this run has an invalid egress proxy.`,
    );
  }
  const host = typeof raw.host === 'string' ? raw.host.trim() : '';
  if (
    !host ||
    host.length > MAX_HOST_LENGTH ||
    /[\s/@?#\\]/.test(host) ||
    (host.includes(':') && isIP(stripBrackets(host)) !== 6)
  ) {
    throw new Error(
      `The ${label} credential LobeHub sent for this run has an invalid egress proxy.`,
    );
  }
  const port = typeof raw.port === 'number' ? raw.port : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(
      `The ${label} credential LobeHub sent for this run has an invalid egress proxy.`,
    );
  }
  const username =
    raw.username === undefined
      ? undefined
      : typeof raw.username === 'string' && raw.username.length <= MAX_CREDENTIAL_LENGTH
        ? raw.username
        : null;
  const password =
    raw.password === undefined
      ? undefined
      : typeof raw.password === 'string' && raw.password.length <= MAX_CREDENTIAL_LENGTH
        ? raw.password
        : null;
  if (username === null || password === null) {
    throw new Error(
      `The ${label} credential LobeHub sent for this run has an invalid egress proxy.`,
    );
  }

  return {
    host,
    ...(password !== undefined ? { password } : {}),
    port,
    protocol: protocol as AgentRunLocalProxyEgressProtocol,
    ...(username !== undefined ? { username } : {}),
  };
}

export interface CreateEgressProxyFetchOptions {
  /** Test-only opt-in to allow tunneling through a loopback test proxy server. */
  allowLoopbackForTest?: boolean;
  connectTimeoutMs?: number;
  lookupHost?: (host: string) => Promise<string[]>;
}

export interface EgressProxyFetchHandle {
  close: () => Promise<void>;
  fetch: typeof fetch;
}

const defaultLookupHost = async (host: string): Promise<string[]> =>
  (await lookup(host, { all: true })).map((entry) => entry.address);

const assertPublicEgressHost = async (
  host: string,
  options: Pick<CreateEgressProxyFetchOptions, 'allowLoopbackForTest' | 'lookupHost'>,
): Promise<void> => {
  if (options.allowLoopbackForTest) return;
  if (isPrivateOrLoopbackHost(host)) {
    throw new Error('The egress proxy host cannot be a private or loopback address.');
  }
  if (isIP(stripBrackets(host)) !== 0) return;
  const addresses = await (options.lookupHost ?? defaultLookupHost)(host).catch(() => []);
  if (addresses.length === 0 || addresses.some((address) => isPrivateOrLoopbackHost(address))) {
    throw new Error('The egress proxy host resolved to an unavailable or private address.');
  }
};

/**
 * Builds an undici-backed `fetch` bound to an account-scoped SOCKS5 or HTTP(S)
 * egress proxy. Uses `undici.fetch` from the same package as the dispatcher so
 * it never mismatches Node's built-in undici symbols.
 */
export async function createEgressProxyFetch(
  proxy: AgentRunLocalProxyEgress,
  options: CreateEgressProxyFetchOptions = {},
): Promise<EgressProxyFetchHandle> {
  await assertPublicEgressHost(proxy.host, options);
  const timeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const bare = stripBrackets(proxy.host);
  const formattedHost = bare.includes(':') ? `[${bare}]` : bare;

  let dispatcher: Dispatcher;
  if (proxy.protocol === 'socks5' || proxy.protocol === 'socks5h') {
    dispatcher = new Socks5ProxyAgent(`socks5://${formattedHost}:${proxy.port}`, {
      connectTimeout: timeoutMs,
      ...(proxy.username !== undefined ? { username: proxy.username } : {}),
      ...(proxy.password !== undefined ? { password: proxy.password } : {}),
    });
  } else {
    const token =
      proxy.username !== undefined
        ? `Basic ${Buffer.from(`${proxy.username}:${proxy.password ?? ''}`).toString('base64')}`
        : undefined;
    dispatcher = new ProxyAgent({
      connectTimeout: timeoutMs,
      ...(token ? { token } : {}),
      uri: `${proxy.protocol}://${formattedHost}:${proxy.port}`,
    });
  }

  const proxiedFetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    undiciFetch(input as Parameters<typeof undiciFetch>[0], {
      ...(init as Parameters<typeof undiciFetch>[1]),
      dispatcher,
    })) as unknown as typeof fetch;

  return {
    close: async () => {
      await dispatcher.close().catch(() => {});
    },
    fetch: proxiedFetch,
  };
}
