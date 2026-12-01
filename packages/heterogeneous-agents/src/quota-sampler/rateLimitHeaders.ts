import type { QuotaLimitReading } from '../quota/types';
import { parseResetsAt } from './usageApi';

const UNIFIED_PREFIX = 'anthropic-ratelimit-unified-';
const UTILIZATION_SUFFIX = '-utilization';

/** Minimal header reader, satisfied by both `Headers` and a plain lookup. */
export interface RateLimitHeaderSource {
  get: (name: string) => string | null;
  keys?: () => Iterable<string>;
}

const toLimit = (claim: string): Pick<QuotaLimitReading, 'limitType' | 'scopeKey'> | null => {
  if (claim === '5h') return { limitType: 'session', scopeKey: '' };
  if (claim === '7d') return { limitType: 'weekly_all', scopeKey: '' };

  // Model-scoped weekly windows arrive as `7d_<model>`, e.g. `7d_opus`.
  const scoped = /^7d_([a-z][\w-]*)$/i.exec(claim);
  if (scoped) {
    const model = scoped[1];
    return {
      limitType: 'weekly_scoped',
      scopeKey: model.charAt(0).toUpperCase() + model.slice(1),
    };
  }

  return null;
};

/** The `<claim>` part of every `anthropic-ratelimit-unified-<claim>-utilization` header. */
const listClaims = (headers: RateLimitHeaderSource): string[] => {
  const claims = new Set<string>(['5h', '7d']);
  if (headers.keys) {
    for (const key of headers.keys()) {
      const lower = key.toLowerCase();
      if (lower.startsWith(UNIFIED_PREFIX) && lower.endsWith(UTILIZATION_SUFFIX)) {
        claims.add(lower.slice(UNIFIED_PREFIX.length, -UTILIZATION_SUFFIX.length));
      }
    }
  }
  return [...claims];
};

/**
 * Map the subscription rate-limit headers Anthropic attaches to a Messages
 * response (`anthropic-ratelimit-unified-5h-utilization` and friends) onto the
 * same flat readings the `/api/oauth/usage` path produces. Utilization arrives
 * as a 0–1 fraction and resets as epoch seconds. A window without a parseable
 * utilization is skipped rather than reported as 0%.
 */
export const mapClaudeRateLimitHeadersToReadings = (
  headers: RateLimitHeaderSource,
  capturedAt: number,
): QuotaLimitReading[] => {
  const readings: QuotaLimitReading[] = [];

  for (const claim of listClaims(headers)) {
    const limit = toLimit(claim);
    if (!limit) continue;

    const rawUtilization = headers.get(`${UNIFIED_PREFIX}${claim}${UTILIZATION_SUFFIX}`);
    if (rawUtilization == null || rawUtilization.trim() === '') continue;
    const fraction = Number(rawUtilization);
    if (!Number.isFinite(fraction)) continue;

    // `rejected` means this window is exhausted and the request was refused.
    const rejected = headers.get(`${UNIFIED_PREFIX}${claim}-status`) === 'rejected';

    readings.push({
      ...limit,
      capturedAt,
      ...(rejected ? { rateLimited: true } : {}),
      resetsAt: parseResetsAt(headers.get(`${UNIFIED_PREFIX}${claim}-reset`)),
      utilization: Math.round(fraction * 100),
    });
  }

  return readings;
};
