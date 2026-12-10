// Fixture: delegates to Node.js stdlib, es-toolkit, and zod.
import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { chunk } from 'es-toolkit';
import { z } from 'zod';

const BridgeConfigSchema = z.object({
  host: z.string().min(1),
  port: z.coerce.number().int().min(1).max(65_535),
  tls: z.coerce.boolean().default(true),
});

export function parseBridgeConfig(raw: Record<string, unknown>) {
  return BridgeConfigSchema.parse(raw);
}

export function isIpHost(host: string): boolean {
  return isIP(host) !== 0;
}

export function safeTokenMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export async function processInBatches<T>(items: T[], fn: (batch: T[]) => Promise<void>) {
  for (const batch of chunk(items, 20)) {
    await fn(batch);
    await delay(100);
  }
}
