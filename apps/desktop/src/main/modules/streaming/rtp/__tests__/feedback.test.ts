import { describe, expect, it } from 'vitest';

import { NackTracker } from '../nackTracker';
import { buildGenericNack, buildPli, parseFeedback } from '../rtcp';

const nackedSequences = (packet: Buffer) => {
  const out: number[] = [];
  for (let offset = 12; offset < packet.length; offset += 4) {
    const pid = packet.readUInt16BE(offset);
    const blp = packet.readUInt16BE(offset + 2);
    out.push(pid);
    for (let bit = 0; bit < 16; bit++) if (blp & (1 << bit)) out.push((pid + bit + 1) & 0xffff);
  }
  return out;
};

describe('buildGenericNack', () => {
  it('packs nearby sequence numbers into one FCI and starts a new one past 16', () => {
    const packet = buildGenericNack(1, 42, [100, 101, 117, 118]);
    expect(packet[0]).toBe(0x81); // V=2, FMT=1
    expect(packet[1]).toBe(205);
    expect(packet.readUInt16BE(2)).toBe(packet.length / 4 - 1);
    expect(packet.readUInt32BE(8)).toBe(42);
    expect(packet.length).toBe(12 + 2 * 4);
    expect(nackedSequences(packet)).toEqual([100, 101, 117, 118]);
  });

  it('handles a run across the sequence wrap', () => {
    expect(nackedSequences(buildGenericNack(1, 42, [65_535, 0, 1]))).toEqual([65_535, 0, 1]);
  });
});

describe('buildPli', () => {
  it('names the sender and the video source, and reads back as a keyframe request', () => {
    const pli = buildPli(0x10, 0x4c_4f_42_01);
    expect([...pli]).toEqual([0x81, 206, 0, 2, 0, 0, 0, 0x10, 0x4c, 0x4f, 0x42, 0x01]);
    expect(parseFeedback(pli)).toEqual({ keyframe: true });
  });
});

describe('parseFeedback', () => {
  it('finds a PLI inside a compound packet after a receiver report', () => {
    const rr = Buffer.alloc(8);
    rr[0] = 0x80;
    rr[1] = 201;
    rr.writeUInt16BE(1, 2);
    const pli = Buffer.alloc(12);
    pli[0] = 0x81;
    pli[1] = 206;
    pli.writeUInt16BE(2, 2);
    expect(parseFeedback(Buffer.concat([rr, pli]))).toEqual({ keyframe: true });
    expect(parseFeedback(rr)).toEqual({ keyframe: false });
  });

  it('treats a FIR as a keyframe request and survives a truncated packet', () => {
    const fir = Buffer.alloc(20);
    fir[0] = 0x84;
    fir[1] = 206;
    fir.writeUInt16BE(4, 2);
    expect(parseFeedback(fir)).toEqual({ keyframe: true });
    expect(parseFeedback(fir.subarray(0, 6))).toEqual({ keyframe: false });
  });
});

describe('NackTracker', () => {
  it('requests a gap at once, retries after one RTT, then gives up', () => {
    const tracker = new NackTracker();
    tracker.onPacket(10, 0);
    tracker.onPacket(13, 0);
    expect(tracker.takeDetected()).toBe(2);
    expect(tracker.due(0, 50)).toEqual([11, 12]);
    expect(tracker.due(20, 50)).toEqual([]);
    expect(tracker.due(60, 50)).toEqual([11, 12]);
    expect(tracker.due(120, 50)).toEqual([]);
    expect(tracker.pending).toBe(0);
  });

  it('stops asking for a packet once it arrives', () => {
    const tracker = new NackTracker();
    tracker.onPacket(1, 0);
    tracker.onPacket(4, 0);
    tracker.due(0, 50);
    tracker.onPacket(2, 10);
    expect(tracker.due(60, 50)).toEqual([3]);
  });

  it('tracks gaps across the 16-bit wrap and ignores reordering within the window', () => {
    const tracker = new NackTracker();
    tracker.onPacket(65_534, 0);
    tracker.onPacket(1, 0);
    expect(tracker.due(0, 50)).toEqual([65_535, 0]);
  });

  it('resets instead of requesting a gap too large to recover', () => {
    const tracker = new NackTracker({ maxGap: 100 });
    tracker.onPacket(0, 0);
    tracker.onPacket(5000, 0);
    expect(tracker.due(0, 50)).toEqual([]);
  });
});
