// Limit each poller to four sequential batches per second even when every
// operation has more pages. Empty queues and DB failures take the idle path.
// Item-level failures already carry a durable, exponentially delayed due time.
export function startQueuePoll(
  drain: () => Promise<boolean | void>,
  onFailure: (error: unknown) => void,
  idleMs = 30_000,
) {
  const tick = async () => {
    let delay = idleMs;
    try {
      if (await drain()) delay = 250;
    } catch (error) {
      onFailure(error);
    }
    setTimeout(tick, delay).unref();
  };
  void tick();
}
