import type { RealtimeStatus } from './hub';

/**
 * While push is live, a view re-reads on its invalidations and polls only this often, so a
 * notice the server failed to send costs minutes at worst instead of going unnoticed.
 */
export const REALTIME_SAFETY_REFRESH_MS = 5 * 60_000;

/**
 * Safety net for views that follow Agent runs while push is live. Run notices re-read the view
 * at once and again shortly after (the hub's settle re-emit), but not every change in such a view
 * is a run transition, so these keep a shorter net than plain invalidation topics.
 */
export const RUN_LIVE_REFRESH_MS = 60_000;

/**
 * The polling interval for a view that also listens to the hub: its own `fallbackMs` until push
 * is live, then `liveMs` (the safety net by default). Never polls faster than `fallbackMs`.
 * `0` stays `0`: a view that does not poll does not start because push is down.
 */
export const liveRefreshInterval = (
  status: RealtimeStatus,
  fallbackMs: number,
  liveMs: number = REALTIME_SAFETY_REFRESH_MS,
): number => {
  if (fallbackMs <= 0) return 0;
  return status === 'live' ? Math.max(fallbackMs, liveMs) : fallbackMs;
};
