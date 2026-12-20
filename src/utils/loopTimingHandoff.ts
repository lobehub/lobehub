import { loopBrowserMilestonesSchema } from '@lobechat/types';
import { z } from 'zod';

const storageKey = 'lobehub.loop.browser-clock.v1';
export const sampleLimit = 64;
const saved = z.strictObject({
  operationId: z.string().min(1).max(256),
  origin: z.number().finite().nonnegative(),
  value: loopBrowserMilestonesSchema,
});

type Entry = z.infer<typeof saved>;

// One replacement per page exit. Never store chat text, account identity,
// credentials or responses. sessionStorage is scoped to this browsing context.
export function saveLoopClocks(entries: Entry[]) {
  try {
    if (entries.length) sessionStorage.setItem(storageKey, JSON.stringify(entries));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Private browsing, disabled storage or quota must not block navigation.
  }
}

// Only a full reload of the initiating page can continue its clock. A newly
// opened tab can inherit a copy of sessionStorage but is a normal navigation.
// Consume entries once. Never infer offsets for events we didn't observe.
export function takeLoopClock(operationId: string) {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return;
    const nav = performance.getEntriesByType('navigation')[0] as
      PerformanceNavigationTiming | undefined;
    if (raw.length > 64 * 1024 || nav?.type !== 'reload') {
      sessionStorage.removeItem(storageKey);
      return;
    }
    const clocks = z.array(saved).max(sampleLimit).parse(JSON.parse(raw));
    const entry = clocks.find((e) => e.operationId === operationId);
    if (!entry) return;
    saveLoopClocks(clocks.filter((e) => e.operationId !== operationId));
    const nowMs = performance.timeOrigin + performance.now();
    const elapsed = Math.round(nowMs - entry.origin);
    if (
      !Number.isFinite(elapsed) ||
      entry.value.reloadMs === undefined ||
      elapsed < entry.value.reloadMs ||
      elapsed > 7 * 24 * 60 * 60 * 1000
    )
      return;
    return entry;
  } catch {
    saveLoopClocks([]);
    return;
  }
}
