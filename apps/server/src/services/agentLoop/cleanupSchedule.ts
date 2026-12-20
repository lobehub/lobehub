export const cleanupBatchSize = 8;

// Limit each poller to four sequential batches per second even when every
// operation has more pages. Empty queues and DB failures take the idle path.
// Item-level failures already carry a durable, exponentially delayed due time.
export function startCleanupPoll(drain: () => Promise<boolean>, onFailure: () => void) {
  const tick = async () => {
    let delay = 30_000;
    try {
      if (await drain()) delay = 250;
    } catch {
      onFailure();
    } finally {
      setTimeout(tick, delay).unref();
    }
  };
  void tick();
}
