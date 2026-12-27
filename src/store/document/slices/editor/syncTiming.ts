import { EDITOR_DEBOUNCE_TIME, EDITOR_MAX_WAIT } from '@lobechat/const';

/**
 * When a deferred read of the editor, or an autosave, runs: `wait` after the
 * last edit, and no later than `maxWait` after the first edit it covers.
 */
export interface DebounceTiming {
  maxWait: number;
  wait: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Cost of reading a page's editor (JSON + Markdown export and the dirty check)
 * before it was measured once, from the stored Markdown length. A 10 MiB page
 * (about 4 M Markdown characters) measured about 1 s.
 */
export const estimateSyncCostMs = (markdownLength: number): number => markdownLength / 4000;

/**
 * Size of a body save (serialized editor JSON plus Markdown) before one was
 * sent: from the stored Markdown length (the JSON is about three times
 * longer), or from how long the load's JSON export took when the page has no
 * Markdown yet (written as editor JSON only): a 10.6 MB body exported in
 * about 170 ms, so about 60 KB per millisecond.
 */
export const estimateBodyBytes = (markdownLength: number, loadExportMs = 0): number =>
  Math.max(markdownLength * 4, loadExportMs * 60_000);

/**
 * Deferred read of an editor that is ahead of the store (room pages, pages
 * without autosave). It runs once the user pauses for four reads' worth of
 * time, and at least every forty reads' worth while they keep typing, so a
 * read never takes more than about a fortieth of the main thread.
 *
 * - wait = clamp(4 × cost, 300 ms, 5 s)
 * - maxWait = clamp(40 × cost, 2 s, 60 s)
 */
export const getDeferredSyncTiming = (costMs: number): DebounceTiming => ({
  maxWait: Math.round(clamp(40 * costMs, 2000, 60_000)),
  wait: Math.round(clamp(4 * costMs, 300, 5000)),
});

/**
 * Autosave of a stored page, scaled by the body it sends and how long the last
 * save took, so a long page saves far less often than every few seconds. A page
 * up to 2 MB keeps the editor-wide 1 s / 5 s debounce.
 *
 * - wait = clamp(500 ms × MB, 1 s, 10 s)
 * - maxWait = clamp(max(2 s × MB, 20 × last save duration), 5 s, 60 s)
 */
export const getAutoSaveTiming = ({
  bytes,
  durationMs,
}: {
  bytes: number;
  durationMs: number;
}): DebounceTiming => {
  const megabytes = bytes / 1_000_000;
  return {
    maxWait: Math.round(
      clamp(Math.max(2000 * megabytes, 20 * durationMs), EDITOR_MAX_WAIT, 60_000),
    ),
    wait: Math.round(clamp(500 * megabytes, EDITOR_DEBOUNCE_TIME, 10_000)),
  };
};
