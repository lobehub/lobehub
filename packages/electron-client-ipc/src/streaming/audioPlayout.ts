/** Audio held ahead of the output so a late packet still plays on time. */
export const AUDIO_TARGET_DELAY_S = 0.04;
/** Beyond this much queued audio the playout has fallen behind; chunks are dropped to catch up. */
export const AUDIO_MAX_DELAY_S = 0.2;

/**
 * Places decoded audio chunks back to back on the output clock, about 40 ms ahead of now. When the
 * queue runs dry (a late packet, a pause in the sound) it starts again 40 ms ahead; when it has grown
 * past 200 ms (the sender's clock runs fast, or the output stalled) new chunks are dropped until it
 * drains, so the delay never drifts upwards.
 */
export class AudioPlayout {
  private nextStart?: number;

  constructor(
    private readonly targetDelayS = AUDIO_TARGET_DELAY_S,
    private readonly maxDelayS = AUDIO_MAX_DELAY_S,
  ) {}

  /** The output time to start a chunk of `durationS` arriving at `now`, or undefined to drop it. */
  place(now: number, durationS: number): number | undefined {
    if (this.nextStart === undefined || this.nextStart < now) {
      this.nextStart = now + this.targetDelayS;
    } else if (this.nextStart - now > this.maxDelayS) {
      return undefined;
    }
    const start = this.nextStart;
    this.nextStart += durationS;
    return start;
  }

  /** Forgets the queue, e.g. when sound is turned off. */
  reset() {
    this.nextStart = undefined;
  }
}
