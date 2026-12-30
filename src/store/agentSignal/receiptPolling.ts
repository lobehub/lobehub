/** First poll of a topic's receipt window, right after new work starts in it. */
export const RECEIPT_POLL_INITIAL_MS = 3000;

/** Upper bound for one backoff sleep, so the receipt surface still catches late async work. */
export const RECEIPT_POLL_MAX_MS = 60_000;

/** How long a topic keeps polling for receipts after new work starts in it, while push is off. */
export const RECEIPT_POLL_WINDOW_MS = 5 * 60_000;

export interface ReceiptPollWindow {
  /** Interval to the next poll; `0` once the window has closed. */
  nextMs: number;
  startedAt: number;
}

/**
 * The wait before the next receipt poll: doubles with every poll in a row that brought nothing
 * new (from 3s up to a minute) and ends with the window, so the last poll lands on its close.
 */
export const nextReceiptPollMs = ({
  emptyRefreshes,
  now,
  startedAt,
}: {
  emptyRefreshes: number;
  now: number;
  startedAt: number;
}): number => {
  const remainingMs = RECEIPT_POLL_WINDOW_MS - (now - startedAt);
  if (remainingMs <= 0) return 0;

  const backoffStep = Math.max(emptyRefreshes - 1, 0);
  const backoffMs = Math.min(RECEIPT_POLL_INITIAL_MS * 2 ** backoffStep, RECEIPT_POLL_MAX_MS);
  return Math.min(backoffMs, remainingMs);
};
