import { EdgeConfig as EdgeConfigReader } from '@lobechat/edge-config';

import { redisService } from '@/server/services/redis';

/**
 * Edge Config for server code. With `INTERNAL_REDIS_URL` set it reads the internal Redis
 * through `redisService.edgeConfig`; otherwise it reads Vercel Edge Config.
 */
export class EdgeConfig extends EdgeConfigReader {
  constructor() {
    super({ readRedis: redisService.edgeConfig.read });
  }
}
