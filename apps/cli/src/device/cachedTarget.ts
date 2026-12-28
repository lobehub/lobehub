import { createHash } from 'node:crypto';

import { decodeJwt } from 'jose';

import { resolveExecToken } from './execToken';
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

const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

export const gatewayCacheKeyFor = (serverUrl: string) => `gw:${sha256Hex(serverUrl)}`;

export const execTokenCacheKeyFor = (params: {
  auth: Pick<Auth, 'serverUrl' | 'token'>;
  deviceId: string;
  workspaceId: string;
}) =>
  `tok:${sha256Hex(`${params.auth.serverUrl}\0${sha256Hex(params.auth.token)}\0${params.workspaceId}\0${params.deviceId}`)}`;

const computeTokenCacheTtlMs = (token: string, now = Date.now()): number => {
  try {
    const claims = decodeJwt(token);
    if (typeof claims.exp === 'number' && Number.isFinite(claims.exp)) {
      const remaining = claims.exp * 1000 - EXEC_TOKEN_EXPIRY_SKEW_MS - now;
      return Math.min(EXEC_TOKEN_MAX_TTL_MS, remaining);
    }
  } catch {
    // Opaque token without JWT exp: cap conservatively.
  }
  return EXEC_TOKEN_MAX_TTL_MS;
};

export interface ResolveCachedDeviceTargetResult {
  /** Cache entries freshly resolved on a miss; write after the pool host is up. */
  cacheEntries: PoolCacheEntry[];
  gatewayUrl: string;
  token: string;
}

export interface ResolveCachedDeviceTargetDeps {
  getCache?: typeof getPoolCache;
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
 * (never written to disk) and expire well before their JWT `exp`.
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
  const resolveGatewayFn = deps.resolveGatewayFn ?? resolveCliDeviceGateway;
  const resolveExecTokenFn = deps.resolveExecTokenFn ?? resolveExecToken;

  const gwKey = params.gatewayOverride ? undefined : gatewayCacheKeyFor(params.auth.serverUrl);
  const tokKey = params.workspaceId
    ? execTokenCacheKeyFor({
        auth: params.auth,
        deviceId: params.deviceId,
        workspaceId: params.workspaceId,
      })
    : undefined;

  const lookupKeys = [gwKey, tokKey].filter((k): k is string => Boolean(k));
  const cached = lookupKeys.length > 0 ? await getCache(lookupKeys, params.poolOptions) : {};

  const cacheEntries: PoolCacheEntry[] = [];

  let gatewayUrl = gwKey ? cached[gwKey] : undefined;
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
    if (gwKey) {
      cacheEntries.push({ key: gwKey, ttlMs: GATEWAY_CACHE_TTL_MS, value: gatewayUrl });
    }
  }

  let token = tokKey ? cached[tokKey] : undefined;
  if (!token) {
    try {
      token = await resolveExecTokenFn(
        params.auth,
        { deviceId: params.deviceId, workspaceId: params.workspaceId },
        params.command ? { command: params.command } : undefined,
      );
    } catch (err) {
      return {
        detail: `Could not get an exec token for this device: ${(err as Error).message}`,
        kind: 'exec_token',
        ok: false,
      };
    }
    if (tokKey) {
      const ttlMs = computeTokenCacheTtlMs(token);
      if (ttlMs >= MIN_CACHEABLE_TOKEN_TTL_MS) {
        cacheEntries.push({ key: tokKey, ttlMs, value: token });
      }
    }
  }

  // Write immediately if the pool host is already up; callers also invoke
  // `warmDeviceTargetCache` after the first pooled call spawns the host.
  if (cacheEntries.length > 0) {
    void setCache(cacheEntries, params.poolOptions);
  }

  return { cacheEntries, gatewayUrl, ok: true, token };
}

export const warmDeviceTargetCache = async (
  entries: PoolCacheEntry[],
  poolOptions?: RbepPoolClientOptions,
): Promise<void> => {
  if (entries.length === 0) return;
  await setPoolCache(entries, poolOptions);
};

export const invalidateCachedDeviceTarget = async (
  params: {
    auth: Pick<Auth, 'serverUrl' | 'token'>;
    deviceId: string;
    workspaceId?: string;
  },
  poolOptions?: RbepPoolClientOptions,
): Promise<void> => {
  const keys = [gatewayCacheKeyFor(params.auth.serverUrl)];
  if (params.workspaceId) {
    keys.push(
      execTokenCacheKeyFor({
        auth: params.auth,
        deviceId: params.deviceId,
        workspaceId: params.workspaceId,
      }),
    );
  }
  await deletePoolCache(keys, poolOptions);
};
