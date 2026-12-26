export interface CongestionSignal {
  delayGradientMs: number;
  intervalMs: number;
  lost: number;
  receivedPackets: number;
}

const LOSS_THRESHOLD = 0.05;
/** A gradient above this, two reports in a row, means a queue is building on the path. */
const RISING_DELAY_MS = 5;
const DECREASE_FACTOR = 0.85;
const INCREASE_PER_SECOND = 0.05;
/** Reports already in flight after a cut describe the congestion that caused it. */
const HOLD_AFTER_DECREASE_MS = 300;

interface BitrateLimits {
  initial: number;
  max: number;
  min: number;
}

/**
 * Additive-increase / multiplicative-decrease bitrate control driven by the viewer's receiver
 * reports (every ~100 ms): +5 %/s while the link is clean, ×0.85 on loss above 5 % or a queueing
 * delay that keeps rising. Starting values; tune them against M0 measurements.
 */
export class AimdController {
  private bitrate: number;
  private lastUpdateMs?: number;
  private lastDecreaseMs = -Infinity;
  private risingReports = 0;
  private min: number;
  private max: number;

  constructor(options: BitrateLimits) {
    this.bitrate = options.initial;
    this.min = options.min;
    this.max = options.max;
  }

  get current() {
    return Math.round(this.bitrate);
  }

  /**
   * New limits for a running stream. A rate that sat at the old ceiling says nothing about the
   * network, so it goes on from `initial` rather than climbing there at 5 %/s.
   */
  setLimits({ initial, max, min }: BitrateLimits) {
    if (this.bitrate >= this.max) this.bitrate = Math.max(this.bitrate, initial);
    this.max = max;
    this.min = min;
    this.bitrate = Math.min(max, Math.max(min, this.bitrate));
  }

  update(signal: CongestionSignal, nowMs: number): number {
    const elapsedMs = nowMs - (this.lastUpdateMs ?? nowMs - signal.intervalMs);
    this.lastUpdateMs = nowMs;

    const total = signal.lost + signal.receivedPackets;
    const lossy = total > 0 && signal.lost / total > LOSS_THRESHOLD;
    this.risingReports = signal.delayGradientMs > RISING_DELAY_MS ? this.risingReports + 1 : 0;
    const congested = lossy || this.risingReports >= 2;

    if (congested) {
      if (nowMs - this.lastDecreaseMs >= HOLD_AFTER_DECREASE_MS) {
        this.bitrate *= DECREASE_FACTOR;
        this.lastDecreaseMs = nowMs;
      }
    } else if (this.risingReports === 0) {
      this.bitrate *= 1 + (INCREASE_PER_SECOND * elapsedMs) / 1000;
    }
    this.bitrate = Math.min(this.max, Math.max(this.min, this.bitrate));
    return this.current;
  }
}
