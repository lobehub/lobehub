import { createHash } from 'node:crypto';

import { decodeJwt } from 'jose';

import { resolveExecToken, workspaceIdFromDeviceExecToken } from './execToken';
import { describeDeviceGatewayFailure, resolveCliDeviceGateway } from './gatewayEndpoint';
import {
  deletePoolCache,
  getPoolCache,
  type RbepPoolClientOptions,
  setPoolCache,
} from './rbepPool';
import type { PoolCacheEntry } from './rbepPool/protocol';

const GATEWAY_CACHE_TTL_MS = 10 * 60_000;
const EXEC_TOKEN_MAX_TTL_MS = 4 * 60_000;
const EXEC_TOKEN_EXPIRY_SKEW_MS = 30_000;
const MIN_CACHEABLE_TOKEN_TTL_MS = 15_000;

type Auth = { serverUrl: string; token: string; tokenType: 'apiKey' | 'jwt' | 'serviceToken' };
type GatewayEngine = 'go-v1';

const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

export const gatewayCacheKeyFor = (serverUrl: string) => `gw:${sha256Hex(serverUrl)}`;

const encodeCachedGateway = (url: string, engine?: GatewayEngine): string =>
  engine ? JSON.stringify({ engine, url }) : url;

const decodeCachedGateway = (raw: string): { engine?: GatewayEngine; url: string } => {
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { engine?: unknown; url?: unknown };
      if (typeof parsed.url === 'string' && parsed.url) {
        return {
          engine: parsed.engine === 'go-v1' ? 'go-v1' : undefined,
          url: parsed.url,
        };
      }
    } catch {
      // Fall through to treating raw string as URL.
    }
  }
  return { url: raw };
};

export const execTokenCacheKeyFor = (params: {
  auth: Pick<Auth, 'serverUrl' | 'token'>;
  deviceId: string;
  workspaceId: string;
}) =>
  `tok:${sha256Hex(`${params.auth.serverUrl}\0${sha256Hex(params.auth.token)}\0${params.workspaceId}\0${params.deviceId}`)}`;

const computeTokenCacheExpiresAt = (token: string, now = Date.now()): number | null => {
  try {
    const claims = decodeJwt(token);
    // Single-use exec tokens are consumed by the gateway on their first session open and must
    // never be placed in the reusable cache.
    if (claims.single_use === true) return null;
    if (typeof claims.exp === 'number' && Number.isFinite(claims.exp)) {
      const expiresAt = Math.min(
        claims.exp * 1000 - EXEC_TOKEN_EXPIRY_SKEW_MS,
        now + EXEC_TOKEN_MAX_TTL_MS,
      );
      return expiresAt - now >= MIN_CACHEABLE_TOKEN_TTL_MS ? expiresAt : null;
    }
  } catch {
    // Opaque token without JWT exp: cap conservatively.
  }
  return now + EXEC_TOKEN_MAX_TTL_MS;
};

export interface CachedTargetEntry {
  /** Absolute epoch ms deadline so delayed warming computes only the remaining TTL. */
  expiresAt: number;
  key: string;
  minTtlMs?: number;
  value: string;
}

const toLivePoolCacheEntries = (
  entries: CachedTargetEntry[],
  now = Date.now(),
): PoolCacheEntry[] => {
  const live: PoolCacheEntry[] = [];
  for (const entry of entries) {
    const ttlMs = entry.expiresAt - now;
    if (ttlMs >= (entry.minTtlMs ?? 1)) {
      live.push({ key: entry.key, ttlMs, value: entry.value });
    }
  }
  return live;
};

export interface ResolveCachedDeviceTargetResult {
  /** Cache entries freshly resolved on a miss; write after the pool host is up. */
  cacheEntries: CachedTargetEntry[];
  gatewayUrl: string;
  token: string;
  /** Explicit workspaceId, or the workspace resolved by a cross-workspace direct exec token. */
  workspaceId?: string;
}

export interface ResolveCachedDeviceTargetDeps {
  getCache?: typeof getPoolCache;
  now?: () => number;
  resolveExecTokenFn?: typeof resolveExecToken;
  resolveGatewayFn?: typeof resolveCliDeviceGateway;
  setCache?: typeof setPoolCache;
}

/**
 * Resolves `(gatewayUrl, execToken)` for `lh device read|edit|write|cp|exec|context`,
 * consulting the running RBEP pool host's in-memory cache first so warm calls skip
 * both `config.getGlobalConfig` gateway discovery and `mintDeviceExecToken` HTTP round trips.
 *
 * Short-lived exec tokens stay strictly in the local pool daemon's process memory
 * (never written to disk) and expire well before their JWT `exp`. Single-use tokens
 * (`single_use: true`) are never cached.
 */
export async function resolveCachedDeviceTarget(
  params: {
    auth: Auth;
    command?: string;
    deviceId: string;
    gatewayOverride?: string;
    poolOptions?: RbepPoolClientOptions;
    workspaceId?: string;
  },
  deps: ResolveCachedDeviceTargetDeps = {},
): Promise<
  | ({ ok: true } & ResolveCachedDeviceTargetResult)
  | { detail: string; fix?: string; kind: 'exec_token' | 'gateway'; ok: false }
> {
  const getCache = deps.getCache ?? getPoolCache;
  const setCache = deps.setCache ?? setPoolCache;
  const nowFn = deps.now ?? Date.now;
  const resolveGatewayFn = deps.resolveGatewayFn ?? resolveCliDeviceGateway;
  const resolveExecTokenFn = deps.resolveExecTokenFn ?? resolveExecToken;

  const gwKey = params.gatewayOverride ? undefined : gatewayCacheKeyFor(params.auth.serverUrl);
  const tokKey = execTokenCacheKeyFor({
    auth: params.auth,
    deviceId: params.deviceId,
    workspaceId: params.workspaceId ?? 'personal',
  });

  const lookupKeys = [gwKey, tokKey].filter((k): k is string => Boolean(k));
  const cached = lookupKeys.length > 0 ? await getCache(lookupKeys, params.poolOptions) : {};

  const cacheEntries: CachedTargetEntry[] = [];

  let gatewayUrl: string | undefined;
  let gatewayEngine: GatewayEngine | undefined;
  const cachedGw = gwKey ? cached[gwKey] : undefined;
  if (cachedGw) {
    const decoded = decodeCachedGateway(cachedGw);
    gatewayUrl = decoded.url;
    gatewayEngine = decoded.engine;
  }
  if (!gatewayUrl) {
    const gw = await resolveGatewayFn({
      override: params.gatewayOverride,
      serverUrl: params.auth.serverUrl,
    });
    if (!gw.ok) {
      const failure = describeDeviceGatewayFailure(gw, params.auth.serverUrl);
      return {
        detail: failure.detail,
        fix: failure.fix,
        kind: 'gateway',
        ok: false,
      };
    }
    gatewayUrl = gw.endpoint.url;
    gatewayEngine = gw.endpoint.engine;
    if (gwKey) {
      cacheEntries.push({
        expiresAt: nowFn() + GATEWAY_CACHE_TTL_MS,
        key: gwKey,
        value: encodeCachedGateway(gatewayUrl, gatewayEngine),
      });
    }
  }

  // Go gateway tickets (`engine: 'go-v1'`) are scoped to a single terminalId, so never reuse them.
  const canReuseToken = Boolean(tokKey) && gatewayEngine !== 'go-v1';
  let token = canReuseToken && tokKey ? cached[tokKey] : undefined;
  if (!token) {
    try {
      token = await resolveExecTokenFn(
        params.auth,
        {
          deviceId: params.deviceId,
          ...(gatewayEngine ? { engine: gatewayEngine } : {}),
          workspaceId: params.workspaceId,
        },
        params.command ? { command: params.command } : undefined,
      );
    } catch (err) {
      return {
        detail: `Could not get an exec token for this device: ${(err as Error).message}`,
        kind: 'exec_token',
        ok: false,
      };
    }
    if (canReuseToken && tokKey) {
      const expiresAt = computeTokenCacheExpiresAt(token, nowFn());
      if (expiresAt !== null) {
        cacheEntries.push({
          expiresAt,
          key: tokKey,
          minTtlMs: MIN_CACHEABLE_TOKEN_TTL_MS,
          value: token,
        });
      }
    }
  }

  // Write immediately if the pool host is already up; callers also invoke
  // `warmDeviceTargetCache` after the first pooled call spawns the host.
  const liveEntries = toLivePoolCacheEntries(cacheEntries, nowFn());
  if (liveEntries.length > 0) {
    void setCache(liveEntries, params.poolOptions);
  }

  const resolvedWorkspaceId = params.workspaceId ?? workspaceIdFromDeviceExecToken(token);

  return {
    cacheEntries,
    gatewayUrl,
    ok: true,
    token,
    ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
  };
}

export const warmDeviceTargetCache = async (
  entries: CachedTargetEntry[],
  poolOptions?: RbepPoolClientOptions,
  deps: { now?: () => number; setCache?: typeof setPoolCache } = {},
): Promise<void> => {
  const liveEntries = toLivePoolCacheEntries(entries, (deps.now ?? Date.now)());
  if (liveEntries.length === 0) return;
  await (deps.setCache ?? setPoolCache)(liveEntries, poolOptions);
};

export const invalidateCachedDeviceTarget = async (
  params: {
    auth: Pick<Auth, 'serverUrl' | 'token'>;
    deviceId: string;
    workspaceId?: string;
  },
  poolOptions?: RbepPoolClientOptions,
): Promise<void> => {
  const keys = [
    gatewayCacheKeyFor(params.auth.serverUrl),
    execTokenCacheKeyFor({
      auth: params.auth,
      deviceId: params.deviceId,
      workspaceId: params.workspaceId ?? 'personal',
    }),
  ];
  await deletePoolCache(keys, poolOptions);
};
