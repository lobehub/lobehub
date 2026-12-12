import { TRASH_PURGE_TIME_BUDGET_MS } from '@lobechat/const';
import { vi } from 'vitest';

/**
 * Run `fn` with a clock whose first read (the call taking its deadline) is now
 * and every later read is a full time budget on, as if each root were slow.
 */
export const withClockPastBudgetAfterFirstRead = async <T>(fn: () => Promise<T>): Promise<T> => {
  const start = Date.now();
  let reads = 0;
  const clock = vi
    .spyOn(Date, 'now')
    .mockImplementation(() => (reads++ === 0 ? start : start + TRASH_PURGE_TIME_BUDGET_MS));
  try {
    return await fn();
  } finally {
    clock.mockRestore();
  }
};
