import type { HeteroBrainExecTarget } from '@lobechat/types';

import { getValidToken } from '../auth/refresh';
import { pickAuthSource } from '../auth/source';
import { resolveServerUrl } from '../settings';
import { resolveCachedDeviceTarget, warmDeviceTargetCache } from './cachedTarget';
import {
  ensurePoolHost,
  isRbepPoolEnabled,
  prewarmPoolSession,
  type RbepPoolClientOptions,
} from './rbepPool';

export interface PrewarmBrainHandDeps {
  ensureHost?: typeof ensurePoolHost;
  poolOptions?: RbepPoolClientOptions;
  prewarmSession?: typeof prewarmPoolSession;
  resolveAuth?: () => Promise<
    { serverUrl: string; token: string; tokenType: 'apiKey' | 'jwt' | 'serviceToken' } | undefined
  >;
  resolveTarget?: typeof resolveCachedDeviceTarget;
  warmCache?: typeof warmDeviceTargetCache;
}

const resolveAuthSafely = async (): Promise<
  { serverUrl: string; token: string; tokenType: 'apiKey' | 'jwt' | 'serviceToken' } | undefined
> => {
  const source = pickAuthSource({});
  const serverUrl = resolveServerUrl();
  if (source.kind === 'env-jwt' && source.token) {
    return { serverUrl, token: source.token, tokenType: 'jwt' };
  }
  if (source.kind === 'env-api-key' && source.token) {
    return { serverUrl, token: source.token, tokenType: 'apiKey' };
  }
  if (source.kind === 'stored') {
    const valid = await getValidToken().catch(() => undefined);
    if (valid?.status === 'ok' && valid.credentials.accessToken) {
      return { serverUrl, token: valid.credentials.accessToken, tokenType: 'jwt' };
    }
  }
  return undefined;
};

/**
 * Concurrently warms the local RBEP pool host, gateway/token memory cache, and
 * WebSocket + RBEP session to the pre-bound Hand device while the Brain agent
 * CLI is starting up and thinking on Turn 1.
 *
 * Strictly best-effort: never throws and never exits the parent process.
 */
export async function prewarmBrainHandPool(
  brainExec: HeteroBrainExecTarget | undefined,
  deps: PrewarmBrainHandDeps = {},
): Promise<boolean> {
  if (!brainExec || brainExec.mode !== 'local-system' || !brainExec.handDeviceId) {
    return false;
  }
  if (!isRbepPoolEnabled()) return false;

  try {
    const auth = await (deps.resolveAuth ?? resolveAuthSafely)();
    if (!auth) return false;

    const resolveTarget = deps.resolveTarget ?? resolveCachedDeviceTarget;
    const ensureHost = deps.ensureHost ?? ensurePoolHost;
    const warmCache = deps.warmCache ?? warmDeviceTargetCache;
    const prewarmSession = deps.prewarmSession ?? prewarmPoolSession;

    // Resolve target (gateway + workspace exec token) while ensuring the pool
    // host is running in parallel so first-turn cold startup is hidden behind
    // the Brain agent's own startup and Turn-1 reasoning.
    const [target] = await Promise.all([
      resolveTarget({
        auth,
        deviceId: brainExec.handDeviceId,
        poolOptions: deps.poolOptions,
        workspaceId: brainExec.handDeviceWorkspaceId,
      }),
      ensureHost(deps.poolOptions),
    ]);
    if (!target.ok) return false;

    await Promise.all([
      warmCache(target.cacheEntries, deps.poolOptions),
      prewarmSession({
        deviceId: brainExec.handDeviceId,
        gatewayUrl: target.gatewayUrl,
        poolOptions: deps.poolOptions,
        token: target.token,
        workspaceId: brainExec.handDeviceWorkspaceId,
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}
