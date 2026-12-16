import { depacketizeH264 } from './h264';
import { depacketizeH265 } from './h265';
import type { RtpPacket } from './rtp';

export type RtpVideoCodec = 'h264' | 'h265';

export interface AccessUnit {
  key: boolean;
  /** NAL units without start codes or length prefixes, parameter sets included. */
  nalUnits: Uint8Array[];
  /** SPS/PPS (H.264) or VPS/SPS/PPS (H.265) carried in this access unit, in stream order. */
  paramSets?: Uint8Array[];
  /** RTP timestamp (90 kHz). */
  timestamp: number;
}

interface PendingFrame {
  firstArrivalMs: number;
  markerSeq?: number;
  maxSeq: number;
  minSeq: number;
  payloads: Map<number, Uint8Array>;
  timestamp: number;
}

const CODECS = {
  h264: {
    depacketize: depacketizeH264,
    isKey: (type: number) => type === 5,
    isParamSet: (type: number) => type === 7 || type === 8,
    nalType: (nal: Uint8Array) => nal[0] & 0x1f,
  },
  h265: {
    depacketize: depacketizeH265,
    // IRAP pictures: BLA, IDR and CRA.
    isKey: (type: number) => type >= 16 && type <= 21,
    isParamSet: (type: number) => type >= 32 && type <= 34,
    nalType: (nal: Uint8Array) => (nal[0] >> 1) & 0x3f,
  },
} as const;

/**
 * Reassembles RTP packets into access units for a zero-buffer decoder.
 *
 * Frames are released strictly in sequence order and only when every packet from the end of the
 * previous frame to this frame's marker is present, so a later frame never overtakes a gap that a
 * NACK retransmission may still fill. A gap that outlives `expire`'s wait drops the blocked frames
 * and sets `needKeyframe`; from then until a keyframe arrives, complete frames are discarded because
 * their references are gone. A receiver that joins mid-stream starts in that state.
 */
export class FrameAssembler {
  needKeyframe = true;
  droppedFrames = 0;

  private readonly codec: (typeof CODECS)[RtpVideoCodec];
  private readonly maxPendingFrames: number;
  private readonly pending = new Map<number, PendingFrame>();
  private highestSeq?: number;
  private lastMarkerSeq?: number;

  constructor(codec: RtpVideoCodec, options: { maxPendingFrames?: number } = {}) {
    this.codec = CODECS[codec];
    this.maxPendingFrames = options.maxPendingFrames ?? 8;
  }

  get pendingFrames() {
    return this.pending.size;
  }

  push(packet: RtpPacket, nowMs: number): AccessUnit[] {
    const seq = this.unwrap(packet.sequence);
    if (this.lastMarkerSeq !== undefined && seq <= this.lastMarkerSeq) return [];

    let frame = this.pending.get(packet.timestamp);
    if (!frame) {
      frame = {
        firstArrivalMs: nowMs,
        maxSeq: seq,
        minSeq: seq,
        payloads: new Map(),
        timestamp: packet.timestamp,
      };
      this.pending.set(packet.timestamp, frame);
    }
    if (frame.payloads.has(seq)) return [];
    frame.payloads.set(seq, packet.payload);
    frame.minSeq = Math.min(frame.minSeq, seq);
    frame.maxSeq = Math.max(frame.maxSeq, seq);
    if (packet.marker) frame.markerSeq = seq;

    while (this.pending.size > this.maxPendingFrames) this.drop(this.oldest()!);
    return this.drain();
  }

  /** Drops frames blocked for longer than `maxWaitMs` (about one RTT) and releases what follows. */
  expire(nowMs: number, maxWaitMs: number): { dropped: number; units: AccessUnit[] } {
    const before = this.droppedFrames;
    const units: AccessUnit[] = [];
    for (
      let oldest = this.oldest();
      oldest && nowMs - oldest.firstArrivalMs > maxWaitMs;
      oldest = this.oldest()
    ) {
      this.drop(oldest);
      units.push(...this.drain());
    }
    return { dropped: this.droppedFrames - before, units };
  }

  private drain(): AccessUnit[] {
    const units: AccessUnit[] = [];
    for (let frame = this.oldest(); frame; frame = this.oldest()) {
      const complete =
        frame.markerSeq !== undefined && frame.markerSeq - frame.minSeq + 1 === frame.payloads.size;
      if (!complete) break;
      const contiguous =
        this.lastMarkerSeq !== undefined && frame.minSeq === this.lastMarkerSeq + 1;
      if (!this.needKeyframe && !contiguous) break; // a whole frame before this one is still missing

      const unit = this.toAccessUnit(frame);
      this.pending.delete(frame.timestamp);
      this.lastMarkerSeq = frame.markerSeq;
      if (unit && (!this.needKeyframe || unit.key)) {
        this.needKeyframe = false;
        units.push(unit);
      } else {
        this.droppedFrames++;
        this.needKeyframe = true;
      }
    }
    return units;
  }

  private toAccessUnit(frame: PendingFrame): AccessUnit | undefined {
    const ordered = [...frame.payloads.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, payload]) => payload);
    const nalUnits = this.codec.depacketize(ordered);
    if (!nalUnits || nalUnits.length === 0) return undefined;
    const types = nalUnits.map((nal) => this.codec.nalType(nal));
    const paramSets = nalUnits.filter((_, index) => this.codec.isParamSet(types[index]));
    return {
      key: types.some((type) => this.codec.isKey(type)),
      nalUnits,
      paramSets: paramSets.length > 0 ? paramSets : undefined,
      timestamp: frame.timestamp,
    };
  }

  private drop(frame: PendingFrame) {
    this.pending.delete(frame.timestamp);
    this.droppedFrames++;
    this.needKeyframe = true;
    this.lastMarkerSeq = Math.max(this.lastMarkerSeq ?? -Infinity, frame.markerSeq ?? frame.maxSeq);
  }

  private oldest(): PendingFrame | undefined {
    let oldest: PendingFrame | undefined;
    for (const frame of this.pending.values())
      if (!oldest || frame.minSeq < oldest.minSeq) oldest = frame;
    return oldest;
  }

  /** Extends a 16-bit sequence number across wraps, relative to the highest seen so far. */
  private unwrap(sequence: number) {
    if (this.highestSeq === undefined) {
      this.highestSeq = sequence;
      return sequence;
    }
    const delta = ((sequence - (this.highestSeq & 0xffff) + 0x8000) & 0xffff) - 0x8000;
    const extended = this.highestSeq + delta;
    this.highestSeq = Math.max(this.highestSeq, extended);
    return extended;
  }
}
