import type { EdgeConfigClient } from '@vercel/edge-config';
import { createClient } from '@vercel/edge-config';
import createDebug from 'debug';

import { appEnv } from '@/envs/app';
import { redisEnv } from '@/envs/redis';

import type { EdgeConfigData, EdgeConfigKeys } from './types';

const debug = createDebug('lobe-server:edge-config');

/**
 * Reads Edge Config items from the internal Redis: the values of the items that are set.
 * Throws when the store cannot be read.
 */
export type EdgeConfigRedisReader = (keys: readonly string[]) => Promise<Record<string, unknown>>;

export interface EdgeConfigOptions {
  /** The internal Redis store. Server code gets it from `EdgeConfig` in `@/server/services/edgeConfig`. */
  readRedis?: EdgeConfigRedisReader;
}

const getInternalRedisUrl = () => redisEnv.INTERNAL_REDIS_URL || undefined;

/**
 * Edge Config reads go to one of two stores:
 *
 * - `INTERNAL_REDIS_URL` set: the internal Redis, through `options.readRedis`. Without
 *   a reader every read throws, so Vercel is never read in its place.
 * - otherwise `VERCEL_EDGE_CONFIG`: Vercel Edge Config, unchanged.
 *
 * Both throw read errors to the caller, which decides how to degrade.
 *
 * When both are set, Redis wins.
 */
export class EdgeConfig {
  constructor(private readonly options: EdgeConfigOptions = {}) {}

  get client(): EdgeConfigClient {
    if (!appEnv.VERCEL_EDGE_CONFIG) {
      throw new Error('VERCEL_EDGE_CONFIG is not set');
    }
    return createClient(appEnv.VERCEL_EDGE_CONFIG);
  }

  private readRedis(keys: readonly string[]) {
    if (!this.options.readRedis) {
      throw new Error(
        'INTERNAL_REDIS_URL is set but this EdgeConfig has no Redis reader; use EdgeConfig from @/server/services/edgeConfig',
      );
    }
    return this.options.readRedis(keys);
  }

  /**
   * Check if Edge Config is enabled
   */
  static isEnabled() {
    const isEnabled = !!getInternalRedisUrl() || !!appEnv.VERCEL_EDGE_CONFIG;
    debug(
      'INTERNAL_REDIS_URL: %s, VERCEL_EDGE_CONFIG: %s',
      getInternalRedisUrl() ? 'SET' : 'NOT SET',
      appEnv.VERCEL_EDGE_CONFIG ? 'SET' : 'NOT SET',
    );
    debug('EdgeConfig enabled: %s', isEnabled);
    return isEnabled;
  }

  async getValue<K extends EdgeConfigKeys>(key: K): Promise<EdgeConfigData[K] | undefined> {
    if (getInternalRedisUrl()) {
      const values = await this.readRedis([key]);
      return values[key] as EdgeConfigData[K] | undefined;
    }
    return this.client.get<EdgeConfigData[K]>(key);
  }

  async getValues<const K extends EdgeConfigKeys>(keys: K[]): Promise<Pick<EdgeConfigData, K>> {
    if (getInternalRedisUrl()) {
      return (await this.readRedis(keys)) as Pick<EdgeConfigData, K>;
    }
    return this.client.getAll<Pick<EdgeConfigData, K>>(keys);
  }

  getAgentRestrictions = async () => {
    const { assistant_blacklist: blacklist, assistant_whitelist: whitelist } = await this.getValues(
      ['assistant_blacklist', 'assistant_whitelist'],
    );
    return { blacklist, whitelist };
  };

  getFeatureFlags = async () => {
    const featureFlags = await this.getValue('feature_flags');
    debug('Feature flags retrieved: %O', featureFlags);
    return featureFlags;
  };

  getBillboards = async () => {
    const billboards = await this.getValue('billboards');
    debug('Billboards retrieved: %O', billboards);
    return billboards;
  };
}

export * from './types';
