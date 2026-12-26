import { Unwrapper } from './sequence';

interface Missing {
  lastRequestMs?: number;
  tries: number;
}

const MAX_TRIES = 2;

/**
 * Tracks RTP sequence gaps for retransmission requests: a gap is asked for at once, asked again
 * after one RTT, and given up after that. A gap wider than `maxGap` is not worth recovering (the
 * frames it held are long stale); the tracker forgets it and the frame assembler's keyframe request
 * takes over.
 */
export class NackTracker {
  private readonly unwrapper = new Unwrapper(16);
  private readonly missing = new Map<number, Missing>();
  private readonly maxGap: number;
  private highest?: number;
  private detected = 0;

  constructor(options: { maxGap?: number } = {}) {
    this.maxGap = options.maxGap ?? 256;
  }

  get pending() {
    return this.missing.size;
  }

  onPacket(sequence: number, _nowMs: number) {
    const extended = this.unwrapper.unwrap(sequence);
    if (this.highest === undefined || extended <= this.highest) {
      this.missing.delete(extended);
      this.highest ??= extended;
      return;
    }
    const gap = extended - this.highest - 1;
    if (gap > this.maxGap) {
      this.missing.clear();
    } else {
      for (let seq = this.highest + 1; seq < extended; seq++) this.missing.set(seq, { tries: 0 });
      this.detected += gap;
    }
    this.highest = extended;
  }

  /** Sequence numbers (16-bit) to put in a NACK now. */
  due(nowMs: number, rttMs: number): number[] {
    const out: number[] = [];
    for (const [seq, entry] of this.missing) {
      const waited = entry.lastRequestMs === undefined ? Infinity : nowMs - entry.lastRequestMs;
      if (waited < rttMs) continue;
      if (entry.tries >= MAX_TRIES) {
        this.missing.delete(seq);
        continue;
      }
      entry.tries++;
      entry.lastRequestMs = nowMs;
      out.push(seq & 0xffff);
    }
    return out;
  }

  /** Packets newly found missing since the last call: the network loss for receiver reports. */
  takeDetected() {
    const detected = this.detected;
    this.detected = 0;
    return detected;
  }
}
