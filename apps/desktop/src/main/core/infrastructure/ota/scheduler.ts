import { net } from 'electron';

const NETWORK_POLL_INTERVAL = 15_000;

/**
 * Periodic update checks for one OTA component: a first check after `firstDelay`, then one
 * every `interval`, plus one whenever the machine comes back online.
 */
export class OtaCheckScheduler {
  private firstTimer: NodeJS.Timeout | null = null;
  private interval: NodeJS.Timeout | null = null;
  private networkInterval: NodeJS.Timeout | null = null;

  constructor(
    private readonly check: () => unknown,
    private readonly options: { firstDelay: number; interval: number },
  ) {}

  get started() {
    return this.interval !== null;
  }

  start() {
    this.stop();
    this.firstTimer = setTimeout(() => this.check(), this.options.firstDelay);
    this.interval = setInterval(() => this.check(), this.options.interval);
    this.firstTimer.unref?.();
    this.interval.unref?.();
    let online = net.isOnline();
    // ponytail: main process has no online event; polling is cheap and catches offline launches.
    this.networkInterval = setInterval(() => {
      const next = net.isOnline();
      if (next && !online) this.check();
      online = next;
    }, NETWORK_POLL_INTERVAL);
    this.networkInterval.unref?.();
  }

  stop() {
    if (this.firstTimer) clearTimeout(this.firstTimer);
    if (this.interval) clearInterval(this.interval);
    if (this.networkInterval) clearInterval(this.networkInterval);
    this.firstTimer = null;
    this.interval = null;
    this.networkInterval = null;
  }
}
