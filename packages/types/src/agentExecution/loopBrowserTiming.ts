import { z } from 'zod';

// Millisecond offsets from one monotonic browser clock. They are never
// subtracted from server wall times. An absent observation is not a zero.
const offset = z
  .number()
  .int()
  .nonnegative()
  .max(7 * 24 * 60 * 60 * 1000);
export const loopBrowserMilestonesSchema = z.strictObject({
  requestMs: offset,
  responseMs: offset,
  /** First full navigation during an active turn, kept separate from uninterrupted samples. */
  reloadMs: offset.optional(),
  readyMs: offset.optional(),
  frameMs: offset.optional(),
  textMs: offset.optional(),
  paintMs: offset.optional(),
});

export const loopBrowserTimingSchema = loopBrowserMilestonesSchema
  .extend({
    terminalMs: offset,
    appliedMs: offset,
  })
  .refine(
    (t) =>
      t.requestMs <= t.responseMs &&
      t.responseMs <= t.terminalMs &&
      t.terminalMs <= t.appliedMs &&
      [t.readyMs, t.frameMs, t.textMs, t.reloadMs].every(
        (v) => v === undefined || (v >= t.responseMs && v <= t.terminalMs),
      ) &&
      (t.paintMs === undefined || (t.paintMs >= t.responseMs && t.paintMs <= t.appliedMs + 1000)),
  );
export type LoopBrowserTiming = z.infer<typeof loopBrowserTimingSchema>;
