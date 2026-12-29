const name = 'lobe:topic-retirement';

/** A signal only. Other windows re-read their own active topic under their own session. */
export function notifyTopicRetirement() {
  if (typeof window === 'undefined' || !window.BroadcastChannel) return;
  try {
    const channel = new window.BroadcastChannel(name);
    channel.postMessage('revalidate');
    channel.close();
  } catch (error) {
    // The topics are gone already. A browser that blocks storage also blocks this.
    console.warn('[topic] could not tell the other windows', error);
  }
}

/** Multiple headers can observe one active topic. Share their foreground refresh. */
let refreshQueued = false;
const observers = new Set<() => void>();
let channel: BroadcastChannel | undefined;
function revalidate() {
  if (refreshQueued) return;
  refreshQueued = true;
  queueMicrotask(() => {
    refreshQueued = false;
    observers.values().next().value?.();
  });
}
function foreground() {
  if (document.visibilityState !== 'hidden') revalidate();
}

export function watchActiveTopicAccess(check: () => void) {
  observers.add(check);
  if (observers.size === 1) {
    if (window.BroadcastChannel) {
      channel = new window.BroadcastChannel(name);
      channel.onmessage = revalidate;
    }
    window.addEventListener('focus', foreground);
    window.addEventListener('online', foreground);
    document.addEventListener('visibilitychange', foreground);
  }
  return () => {
    observers.delete(check);
    if (observers.size) return;
    channel?.close();
    channel = undefined;
    window.removeEventListener('focus', foreground);
    window.removeEventListener('online', foreground);
    document.removeEventListener('visibilitychange', foreground);
  };
}
