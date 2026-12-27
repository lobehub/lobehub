/**
 * Bounded in-flight counter with an optional FIFO wait lane.
 *
 * Lossy requests (`stream_chunk`, which a later chunk or refetch supersedes)
 * use {@link tryAcquire} and are dropped when full. Stored events were already
 * latched as published by the caller, so nothing will resend them: they use
 * {@link acquire} and wait, in order, for a slot instead of being dropped.
 */
export class InflightGate {
  private active = 0;
  private waiters: Array<() => void> = [];

  constructor(
    private readonly limit: number,
    private readonly maxWaiters: number,
  ) {}

  get inflight(): number {
    return this.active;
  }

  get waiting(): number {
    return this.waiters.length;
  }

  tryAcquire(): boolean {
    if (this.active >= this.limit) return false;
    this.active += 1;
    return true;
  }

  /**
   * Resolve `true` once a slot is held (the caller must {@link release} it), or
   * `false` when the wait queue is full or `timeoutMs` passes first.
   */
  acquire(timeoutMs: number): Promise<boolean> {
    if (this.tryAcquire()) return Promise.resolve(true);
    if (this.waiters.length >= this.maxWaiters) return Promise.resolve(false);

    return new Promise<boolean>((resolve) => {
      const grant = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(grant);
        if (index !== -1) this.waiters.splice(index, 1);
        resolve(false);
      }, timeoutMs);
      this.waiters.push(grant);
    });
  }

  release(): void {
    const next = this.waiters.shift();
    // Hand the slot straight to the oldest waiter so a newcomer cannot jump it.
    if (next) next();
    else this.active -= 1;
  }
}
