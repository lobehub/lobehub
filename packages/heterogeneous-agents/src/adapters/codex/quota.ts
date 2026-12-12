import { toQuotaWindow } from '../../quota/readings';
import type { HeteroQuotaWindow } from '../../quota/snapshot';
import type { QuotaAccountIdentity, QuotaLimitReading } from '../../quota/types';

export type CodexQuotaWindow = HeteroQuotaWindow;

export interface CodexRateLimitSnapshot {
  /** Canonical metered limit identifier, for example `codex` or `codex_other`. */
  limitId: string;
  limitName: string | null;
  primary: CodexQuotaWindow | null;
  secondary: CodexQuotaWindow | null;
}

export interface CodexRateLimitResetCredit {
  expiresAt: number | null;
  grantedAt: number | null;
  /** Opaque backend identifier used only when redeeming this specific credit. */
  id: string | null;
  redeemedAt?: number | null;
  redeemStartedAt?: number | null;
  resetType: string | null;
  status: string;
  title: string | null;
}

export interface CodexRateLimitResetCredits {
  availableCount: number;
  /** Detailed rows when supported by the installed Codex CLI/backend. */
  credits?: CodexRateLimitResetCredit[];
  nextExpiresAt?: number | null;
  totalEarnedCount?: number;
}

export interface CodexQuotaSnapshot {
  /** Credit balance reported by Codex, independent of rate-limit reset credits. */
  credits?: { balance: string | null; unlimited: boolean };
  error: string | null;
  identity?: QuotaAccountIdentity | null;
  provider: 'codex';
  rateLimitResetCredits?: CodexRateLimitResetCredits | null;
  /** Complete multi-bucket view when supported by the installed Codex app-server. */
  rateLimits?: CodexRateLimitSnapshot[];
  readings?: QuotaLimitReading[];
  session: CodexQuotaWindow | null;
  status: 'error' | 'ok' | 'unavailable';
  updatedAt: number;
  weekly: CodexQuotaWindow | null;
}

export type CodexRateLimitResetOutcome =
  'alreadyRedeemed' | 'noCredit' | 'nothingToReset' | 'reset';

/** Preserve provider bucket ids and window lengths across live and persisted views. */
export const codexQuotaReadings = (
  limits: CodexRateLimitSnapshot[],
  capturedAt: number,
): QuotaLimitReading[] =>
  limits.flatMap((limit) => {
    const readings: QuotaLimitReading[] = [];
    for (const [slot, window] of [
      ['primary', limit.primary],
      ['secondary', limit.secondary],
    ] as const) {
      if (!window) continue;
      readings.push({
        capturedAt,
        limitName: limit.limitName,
        limitType: slot === 'primary' ? 'session' : 'weekly_all',
        resetsAt: window.resetsAt,
        scopeKey: limit.limitId.toLowerCase() === 'codex' ? '' : limit.limitId,
        utilization: Math.round(window.usedPercent),
        windowMinutes: window.windowMinutes,
      });
    }
    return readings;
  });

export const buildCodexRateLimits = (
  readings: QuotaLimitReading[],
  now: number,
): CodexRateLimitSnapshot[] => {
  const newest = new Map<string, QuotaLimitReading>();
  for (const reading of readings) {
    if (reading.limitType !== 'session' && reading.limitType !== 'weekly_all') continue;
    const key = JSON.stringify([reading.limitType, reading.scopeKey]);
    const previous = newest.get(key);
    if (!previous || previous.capturedAt < reading.capturedAt) newest.set(key, reading);
  }
  const limits = new Map<string, CodexRateLimitSnapshot>();
  for (const reading of newest.values()) {
    const id = reading.scopeKey || 'codex';
    const limit = limits.get(id) ?? {
      limitId: id,
      limitName: reading.limitName ?? null,
      primary: null,
      secondary: null,
    };
    limit[reading.limitType === 'session' ? 'primary' : 'secondary'] = toQuotaWindow(reading, now);
    limits.set(id, limit);
  }
  return [...limits.values()];
};
