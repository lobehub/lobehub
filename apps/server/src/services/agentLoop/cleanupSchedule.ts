export const cleanupBatchSize = 8;

// Limit each poller to four sequential batches per second even when every
// operation has more pages. Empty queues and DB failures take the idle path.
// Item-level failures already carry a durable, exponentially delayed due time.
export function startQueuePoll(
  drain: () => Promise<boolean | void | 'done'>,
  onFailure: () => void,
  idleMs = 30_000,
) {
  const tick = async () => {
    let delay = idleMs;
    try {
      const more = await drain();
      if (more === 'done') return;
      if (more) delay = 250;
    } catch {
      onFailure();
    }
    setTimeout(tick, delay).unref();
  };
  void tick();
}
