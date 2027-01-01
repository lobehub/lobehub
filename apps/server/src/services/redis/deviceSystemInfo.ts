import type { DeviceSystemInfo } from '@lobechat/device-gateway-client';

import { getJSONFromRedis, RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

/** How long an answer stays at hand for when the device is slow to give a new one. */
const KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * How long to wait for a device that was asked before. About half of them answer
 * within this; the others start with the last answer, which can be `KEPT_MS` old.
 */
const WAIT_MS = 500;

interface KeptAnswer {
  at: number;
  /** Unset when the device was asked for longer than `WAIT_MS` and had no answer. */
  info?: DeviceSystemInfo;
}

export const deviceSystemInfo = {
  /**
   * What a device says about itself, at most `maxAgeMs` old. An older answer is
   * asked for again, but a send does not wait long for it: a device that is busy
   * or asleep takes up to 20 seconds. Then the last answer counts, and the new
   * one is there for the next send.
   */
  async remember(
    scope: { deviceId: string; userId: string; workspaceId?: string },
    fetch: () => Promise<DeviceSystemInfo | undefined>,
    maxAgeMs = 3 * 60 * 1000,
  ): Promise<DeviceSystemInfo | undefined> {
    const redis = await getRedisServiceClient('sendPathCache');
    if (!redis) return fetch();

    const key = RedisKeys.sendPathCache.deviceSystemInfo(
      scope.userId,
      scope.workspaceId ?? 'personal',
      scope.deviceId,
    );
    const kept = await getJSONFromRedis<KeptAnswer>(redis, key).catch(() => null);
    if (kept?.info && Date.now() - kept.at < maxAgeMs) return kept.info;

    const askedAt = Date.now();
    const asked = fetch().then((info) => {
      const at = Date.now();
      const keep = (answer: KeptAnswer, nx?: boolean) =>
        void redis.set(key, JSON.stringify(answer), { nx, px: KEPT_MS }).catch(() => undefined);
      if (info) keep({ at, info });
      // Never in the place of an answer, also not of one that another run got meanwhile.
      else if (at - askedAt > WAIT_MS) keep({ at }, true);
      return info;
    });
    if (!kept) return asked;

    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<DeviceSystemInfo | undefined>((resolve) => {
      timer = setTimeout(() => resolve(kept.info), WAIT_MS);
    });
    try {
      return await Promise.race([asked, waited]);
    } finally {
      clearTimeout(timer);
      // Nobody waits for it any more when the time was up.
      asked.catch(() => undefined);
    }
  },
};
