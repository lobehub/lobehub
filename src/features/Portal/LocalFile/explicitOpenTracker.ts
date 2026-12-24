import { useEffect, useState, useSyncExternalStore } from 'react';

/**
 * How long an `openLocalFile` click qualifies a newly mounted or re-activated
 * Portal tab for automatic cloud-machine wake. Consuming the mark on mount (and
 * expiring unconsumed ones after this window) ensures passively switching back
 * to an old topic minutes later never wakes and bills a sleeping machine.
 */
export const EXPLICIT_OPEN_WINDOW_MS = 5000;

interface ExplicitOpenRecord {
  at: number;
  epoch: number;
}

let nextEpoch = 0;
const explicitOpens = new Map<string, ExplicitOpenRecord>();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const markLocalFileExplicitlyOpened = (tabId: string, now = Date.now()) => {
  nextEpoch += 1;
  explicitOpens.set(tabId, { at: now, epoch: nextEpoch });
  notify();
};

/**
 * Consume a fresh explicit-open mark for `tabId`, if one was recorded within
 * `EXPLICIT_OPEN_WINDOW_MS`. Subsequent passive topic switches find none.
 */
export const consumeLocalFileExplicitOpen = (tabId: string, now = Date.now()): boolean => {
  const entry = explicitOpens.get(tabId);
  if (!entry) return false;
  explicitOpens.delete(tabId);
  notify();
  return now - entry.at <= EXPLICIT_OPEN_WINDOW_MS;
};

export const resetExplicitlyOpenedLocalFiles = () => {
  explicitOpens.clear();
  nextEpoch = 0;
  notify();
};

/**
 * True while the current mount/activation of `tabId` was triggered by an
 * explicit `openLocalFile` gesture (including re-clicking the already-active
 * file row), and `false` for tabs restored passively on reload or topic switch.
 */
export const useExplicitLocalFileOpen = (tabId: string): boolean => {
  const liveEpoch = useSyncExternalStore(
    subscribe,
    () => explicitOpens.get(tabId)?.epoch ?? 0,
    () => 0,
  );
  // The mark is consumed in an effect, never during render: consuming it there
  // would notify other subscribers mid-render, and a double-invoked initializer
  // would find the mark already gone.
  const [explicitTabId, setExplicitTabId] = useState<string>();

  useEffect(() => {
    if (consumeLocalFileExplicitOpen(tabId)) {
      setExplicitTabId(tabId);
    } else if (explicitTabId !== tabId) {
      setExplicitTabId(undefined);
    }
  }, [explicitTabId, liveEpoch, tabId]);

  return explicitTabId === tabId;
};
