import type { HeteroQuotaWindow } from '@lobechat/electron-client-ipc';

/** Before this share of a window has gone by, a straight-line forecast swings too much to show. */
const MIN_ELAPSED_PERCENT = 10;
/** Below this usage there is too little burn to extrapolate from. */
const MIN_USED_PERCENT = 5;
/** Points ahead of an even burn before a window counts as running out early. */
const AHEAD_THRESHOLD_POINTS = 5;

export type QuotaForecast = { kind: 'lasts' } | { kind: 'runsOut'; runsOutAt: number };

/** Where a window's usage stands against the time that has gone by in it. */
export interface QuotaPace {
  /** Used minus elapsed, in percentage points; negative when under the clock. */
  aheadBy: number;
  elapsedPercent: number;
  /** Null while the window is too young or too lightly used to extrapolate. */
  forecast: QuotaForecast | null;
  resetsAt: number;
  startsAt: number;
}

export const computeQuotaPace = (
  window: HeteroQuotaWindow | null,
  now: number,
): QuotaPace | null => {
  if (!window?.resetsAt || !(window.windowMinutes > 0)) return null;

  const windowMs = window.windowMinutes * 60_000;
  const startsAt = window.resetsAt - windowMs;
  if (window.resetsAt <= now || startsAt >= now) return null;

  const usedPercent = Math.max(0, window.usedPercent);
  if (usedPercent >= 100) return null;

  const elapsedMs = now - startsAt;
  const elapsedPercent = (elapsedMs / windowMs) * 100;
  const aheadBy = usedPercent - elapsedPercent;

  let forecast: QuotaForecast | null = null;
  if (elapsedPercent >= MIN_ELAPSED_PERCENT && usedPercent >= MIN_USED_PERCENT) {
    // Burning ahead of the clock means the rest runs out before the reset.
    forecast =
      aheadBy >= AHEAD_THRESHOLD_POINTS
        ? { kind: 'runsOut', runsOutAt: now + ((100 - usedPercent) * elapsedMs) / usedPercent }
        : { kind: 'lasts' };
  }

  return { aheadBy, elapsedPercent, forecast, resetsAt: window.resetsAt, startsAt };
};

export const isPaceWarning = (pace: QuotaPace | null) => pace?.forecast?.kind === 'runsOut';

export type QuotaPaceNote =
  | { key: string; kind: 'exhausted'; resetsAt: number }
  | { key: string; kind: 'lasts'; resetsAt: number }
  | { key: string; kind: 'runsOut'; resetsAt: number; runsOutAt: number };

/**
 * The one line the panel says about pace, attached under the window it is about:
 * a used-up window first (nothing runs until it resets), else the window that
 * runs out soonest, else the busiest window that lasts until its reset.
 */
export const pickPaceNote = (
  rows: { key: string; window: HeteroQuotaWindow | null }[],
  now: number,
): QuotaPaceNote | null => {
  const exhausted = rows.find(
    ({ window }) =>
      window && window.usedPercent >= 100 && !!window.resetsAt && window.resetsAt > now,
  );
  if (exhausted?.window?.resetsAt) {
    return { key: exhausted.key, kind: 'exhausted', resetsAt: exhausted.window.resetsAt };
  }

  let runsOut: Extract<QuotaPaceNote, { kind: 'runsOut' }> | null = null;
  let lasts: { note: Extract<QuotaPaceNote, { kind: 'lasts' }>; usedPercent: number } | null = null;

  for (const { key, window } of rows) {
    const pace = computeQuotaPace(window, now);
    if (!window || !pace?.forecast) continue;

    if (pace.forecast.kind === 'runsOut') {
      if (!runsOut || pace.forecast.runsOutAt < runsOut.runsOutAt) {
        runsOut = {
          key,
          kind: 'runsOut',
          resetsAt: pace.resetsAt,
          runsOutAt: pace.forecast.runsOutAt,
        };
      }
    } else if (!lasts || window.usedPercent > lasts.usedPercent) {
      lasts = {
        note: { key, kind: 'lasts', resetsAt: pace.resetsAt },
        usedPercent: window.usedPercent,
      };
    }
  }

  return runsOut ?? lasts?.note ?? null;
};

/** Stands in for the duration so a translated sentence can be split around a rolling slot. */
const DURATION_SLOT = '\uE000';

export interface RunsOutSentence {
  after: string;
  before: string;
  /** What the slot shows on its way out: time left until the reset. */
  from: string;
  /** What the slot settles on, and what the sentence is laid out with from the first frame. */
  to: string;
}

/**
 * The "runs out" sentence split around its duration, so the duration can swap once inside a slot
 * sized for the final value instead of re-wrapping the sentence while it counts down.
 */
export const splitRunsOutSentence = (
  render: (duration: string) => string,
  durations: { from: string; to: string },
): RunsOutSentence => {
  const [before, after = ''] = render(DURATION_SLOT).split(DURATION_SLOT);
  return { after, before, ...durations };
};
