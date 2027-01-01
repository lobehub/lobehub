import { EdgeConfig as EdgeConfigReader } from '@lobechat/edge-config';

import { redisService } from '@/server/services/redis';

/**
 * Edge Config for server code: reads the internal Redis (`CONFIG_REDIS_URL`) through
 * `redisService.edgeConfig`.
 */
export class EdgeConfig extends EdgeConfigReader {
  constructor() {
    super({ readRedis: redisService.edgeConfig.read });
  }
}
