import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

import { chunk } from 'es-toolkit';
import { decodeJwt } from 'jose';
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

export function readSubject(token: string): string | null {
  const { sub } = decodeJwt(token);
  return typeof sub === 'string' ? sub : null;
}

export function sanitizeTerminalLine(line: string): string {
  return stripVTControlCharacters(line).trim();
}

export async function fetchWithDeadline(url: string, timeoutMs: number, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
}

export async function processInBatches<T>(items: T[], fn: (batch: T[]) => Promise<void>) {
  for (const batch of chunk(items, 20)) {
    await fn(batch);
    await delay(100);
  }
}
