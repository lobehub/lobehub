/**
 * Extends wrapping counters (16-bit RTP sequence numbers, 32-bit RTP timestamps) to a monotonic
 * number line, relative to the highest value seen: a step of less than half the range counts as
 * forward, anything else as reordering from before it.
 */
export class Unwrapper {
  private highest?: number;
  private readonly range: number;

  constructor(bits: 16 | 32) {
    this.range = 2 ** bits;
  }

  unwrap(value: number): number {
    if (this.highest === undefined) {
      this.highest = value;
      return value;
    }
    const half = this.range / 2;
    const base = ((this.highest % this.range) + this.range) % this.range;
    const delta = ((((value - base + half) % this.range) + this.range) % this.range) - half;
    const extended = this.highest + delta;
    this.highest = Math.max(this.highest, extended);
    return extended;
  }
}
