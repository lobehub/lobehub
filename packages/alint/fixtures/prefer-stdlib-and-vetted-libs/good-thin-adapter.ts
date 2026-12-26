import { setTimeout as delay } from 'node:timers/promises';

export interface RunQuota {
  limit: number;
  used: number;
}

export const isDebugEnabled = (): boolean => Boolean(process.env.DEBUG);

export const remainingQuota = (quota: RunQuota): number => Math.max(0, quota.limit - quota.used);

export const waitBrief = (ms: number, signal?: AbortSignal): Promise<void> =>
  delay(ms, undefined, { signal });
