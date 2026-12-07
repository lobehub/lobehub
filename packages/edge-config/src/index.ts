import type { EdgeConfigClient } from '@vercel/edge-config';
import { createClient } from '@vercel/edge-config';
import createDebug from 'debug';

import { appEnv } from '@/envs/app';

import { getInternalRedisUrl } from './internalRedis';
import { readEdgeConfigFromRedis } from './redis';
import type { EdgeConfigData, EdgeConfigKeys } from './types';

const debug = createDebug('lobe-server:edge-config');

/**
 * Edge Config reads go to one of two stores:
 *
 * - `INTERNAL_REDIS_URL` set: the internal Redis, one key per item (see `./redis`).
 * - otherwise `VERCEL_EDGE_CONFIG`: Vercel Edge Config, unchanged.
 *
 * Both throw read errors to the caller, which decides how to degrade. On Redis, an
 * item whose value is not valid JSON reads as not set and is logged.
 *
 * When both are set, Redis wins.
 */
export class EdgeConfig {
  get client(): EdgeConfigClient {
    if (!appEnv.VERCEL_EDGE_CONFIG) {
      throw new Error('VERCEL_EDGE_CONFIG is not set');
    }
    return createClient(appEnv.VERCEL_EDGE_CONFIG);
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
      const values = await readEdgeConfigFromRedis([key]);
      return values[key] as EdgeConfigData[K] | undefined;
    }
    return this.client.get<EdgeConfigData[K]>(key);
  }

  async getValues<const K extends EdgeConfigKeys>(keys: K[]): Promise<Pick<EdgeConfigData, K>> {
    if (getInternalRedisUrl()) {
      return (await readEdgeConfigFromRedis(keys)) as Pick<EdgeConfigData, K>;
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
