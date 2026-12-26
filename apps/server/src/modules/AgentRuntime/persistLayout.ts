import debug from 'debug';

import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';

const log = debug('lobe-server:agent-runtime:agent-state-manager');

/** How a save lays out the persisted blob. */
export interface PersistLayout {
  /**
   * Store the fixed parts by hash (see `stateParts.ts`). On, unless
   * `AGENT_RUNTIME_STATE_PARTS=0` keeps them inline.
   */
  parts: boolean;
  /**
   * Leave out the copies `slimStateForPersist` drops (see `slimAgentState.ts`):
   * runtime flag `agent_runtime_slim_state`, overridden by
   * `AGENT_RUNTIME_SLIM_STATE`. Off by default.
   */
  slim: boolean;
}

/**
 * Each env override is `0` (kill switch) or `1` (force on). The load path
 * restores both layouts unconditionally, so flipping either is safe for
 * operations in flight.
 *
 * The slim flag is resolved per operation owner and cached here for a few
 * seconds on top of the runtime-config provider's own snapshot cache, so a
 * publish still lands within seconds without a redeploy and a save pays no
 * per-owner lookup. If resolution fails, the blob is saved unslimmed rather
 * than failing the save.
 */
const SLIM_CACHE_TTL_MS = 5000;
const SLIM_CACHE_MAX = 1024;

const envOverride = (name: string): boolean | undefined => {
  const value = process.env[name];
  if (value === '0') return false;
  if (value === '1') return true;
  return undefined;
};

/**
 * Resolved values, keyed by owner ('' for the global value).
 *
 * `getMergedFeatureFlags` always reads the per-user override record when it is
 * given a user id, and that provider does not cache a missing record
 * (`cacheNullSnapshots: false`). Resolving with the owner on every save would
 * therefore put a Redis GET on the per-step write path for every operation
 * whose owner has no override. This cache bounds the lookup to once per owner
 * per TTL.
 */
const slimCache = new Map<string, { expiresAt: number; value: boolean }>();

/** Clear the slim flag resolution cache (for testing). */
export const resetSlimAgentStateCache = () => {
  slimCache.clear();
};

const resolveSlimFlag = async (userId?: string): Promise<boolean> => {
  // Owners without a user id all resolve the global value, so they share a key.
  const cacheKey = userId ?? '';
  const cached = slimCache.get(cacheKey);
  if (cached) {
    if (cached.expiresAt > Date.now()) return cached.value;
    slimCache.delete(cacheKey);
  }

  try {
    const flags = await getServerFeatureFlagsStateFromRuntimeConfig(userId);
    const value = flags.enableSlimAgentState === true;

    // Evict the oldest entry instead of growing with the number of owners.
    if (slimCache.size >= SLIM_CACHE_MAX) {
      const oldestKey = slimCache.keys().next().value;
      if (oldestKey !== undefined) slimCache.delete(oldestKey);
    }
    slimCache.set(cacheKey, { expiresAt: Date.now() + SLIM_CACHE_TTL_MS, value });

    return value;
  } catch (error) {
    // Deliberately not cached: a transient read failure must not pin the flag
    // off for a whole TTL.
    log('Failed to resolve the slim agent state flag, saving the state unslimmed: %O', error);
    return false;
  }
};

export const resolveLayout = async (userId?: string): Promise<PersistLayout> => ({
  parts: envOverride('AGENT_RUNTIME_STATE_PARTS') ?? true,
  slim: envOverride('AGENT_RUNTIME_SLIM_STATE') ?? (await resolveSlimFlag(userId)),
});
