import createDebug from 'debug';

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
 * Edge Config items live in the internal Redis (`INTERNAL_REDIS_URL`), read through
 * `options.readRedis`. Read errors are thrown to the caller, which decides how to degrade.
 */
export class EdgeConfig {
  constructor(private readonly options: EdgeConfigOptions = {}) {}

  private readRedis(keys: readonly string[]) {
    if (!getInternalRedisUrl()) {
      throw new Error('INTERNAL_REDIS_URL is not set');
    }
    if (!this.options.readRedis) {
      throw new Error(
        'INTERNAL_REDIS_URL is set but this EdgeConfig has no Redis reader; use EdgeConfig from @/server/services/edgeConfig',
      );
    }
    return this.options.readRedis(keys);
  }

  static isEnabled() {
    const isEnabled = !!getInternalRedisUrl();
    debug('EdgeConfig enabled: %s', isEnabled);
    return isEnabled;
  }

  async getValue<K extends EdgeConfigKeys>(key: K): Promise<EdgeConfigData[K] | undefined> {
    const values = await this.readRedis([key]);
    return values[key] as EdgeConfigData[K] | undefined;
  }

  async getValues<const K extends EdgeConfigKeys>(keys: K[]): Promise<Pick<EdgeConfigData, K>> {
    return (await this.readRedis(keys)) as Pick<EdgeConfigData, K>;
  }

  getAgentRestrictions = async () => {
    const { assistant_blacklist: blacklist, assistant_whitelist: whitelist } = await this.getValues(
      ['assistant_blacklist', 'assistant_whitelist'],
    );
    return { blacklist, whitelist };
  };

  getBillboards = async () => {
    const billboards = await this.getValue('billboards');
    debug('Billboards retrieved: %O', billboards);
    return billboards;
  };
}

export * from './types';
