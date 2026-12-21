import { describe, expect, it } from 'vitest';

import { FrameAssembler } from '../frameAssembler';
import { parseRtp } from '../rtp';
import { frame, fuA, h264Nal, h265Nal, stapA } from './packets';

const sps = h264Nal(7, 3);
const pps = h264Nal(8, 2);
const keyframe = (sequence: number, timestamp: number) =>
  frame(sequence, timestamp, [stapA(sps, pps), ...fuA(h264Nal(5, 12), 5)]);
const delta = (sequence: number, timestamp: number) => frame(sequence, timestamp, [h264Nal(1, 6)]);

const feed = (assembler: FrameAssembler, packets: Uint8Array[], now = 0) =>
  packets.flatMap((raw) => assembler.push(parseRtp(raw)!, now));

describe('FrameAssembler (H.264)', () => {
  it('delivers complete frames in order with keyframe and parameter sets marked', () => {
    const assembler = new FrameAssembler('h264');
    const units = feed(assembler, [...keyframe(10, 3000), ...delta(14, 6000)]);
    expect(units.map((unit) => [unit.timestamp, unit.key])).toEqual([
      [3000, true],
      [6000, false],
    ]);
    expect(units[0].nalUnits).toHaveLength(3);
    expect(units[0].paramSets).toEqual([sps, pps]);
    expect(units[1].paramSets).toBeUndefined();
  });

  it('reorders packets of one frame that arrive out of order', () => {
    const assembler = new FrameAssembler('h264');
    const packets = keyframe(100, 1);
    expect(feed(assembler, [packets[2], packets[0], packets[3]])).toEqual([]);
    expect(feed(assembler, [packets[1]]).map((unit) => unit.timestamp)).toEqual([1]);
  });

  it('waits for a retransmitted packet, then delivers both frames in order', () => {
    const assembler = new FrameAssembler('h264');
    const first = keyframe(0, 1);
    const lost = delta(4, 2);
    const third = delta(5, 3);
    expect(feed(assembler, first)).toHaveLength(1);
    // The single-packet frame at sequence 4 is missing; frame 3 is complete but must not jump ahead.
    expect(feed(assembler, third)).toEqual([]);
    expect(assembler.expire(10, 100)).toEqual({ dropped: 0, units: [] });
    expect(feed(assembler, lost, 20).map((unit) => unit.timestamp)).toEqual([2, 3]);
    expect(assembler.needKeyframe).toBe(false);
  });

  it('keeps a large frame whose packets are still arriving, however long it takes to send', () => {
    const assembler = new FrameAssembler('h264');
    const packets = keyframe(0, 1);
    for (const [index, raw] of packets.slice(0, -1).entries()) {
      assembler.push(parseRtp(raw)!, index * 20);
      expect(assembler.expire(index * 20 + 15, 30)).toEqual({ dropped: 0, units: [] });
    }
    const last = (packets.length - 1) * 20;
    expect(feed(assembler, packets.slice(-1), last).map((unit) => unit.key)).toEqual([true]);
  });

  it('drops a frame whose packet never arrives, then waits for the next keyframe', () => {
    const assembler = new FrameAssembler('h264');
    feed(assembler, keyframe(0, 1), 0);
    const broken = frame(4, 2, fuA(h264Nal(1, 12), 5)); // 3 fragments
    feed(assembler, [broken[0], broken[2]], 0);
    const afterGap = delta(7, 3);
    expect(feed(assembler, afterGap, 0)).toEqual([]);

    expect(assembler.expire(150, 100)).toEqual({ dropped: 2, units: [] });
    expect(assembler.needKeyframe).toBe(true);
    // A delta frame cannot be decoded without the reference it lost.
    expect(feed(assembler, delta(8, 4), 160)).toEqual([]);
    const recovered = feed(assembler, keyframe(9, 5), 170);
    expect(recovered.map((unit) => [unit.timestamp, unit.key])).toEqual([[5, true]]);
    expect(assembler.needKeyframe).toBe(false);
  });

  it('keeps going across the 16-bit sequence wrap', () => {
    const assembler = new FrameAssembler('h264');
    const units = feed(assembler, [...keyframe(65_533, 1), ...delta(1, 2), ...delta(2, 3)]);
    expect(units.map((unit) => unit.timestamp)).toEqual([1, 2, 3]);
  });

  it('ignores duplicates and packets of frames already delivered', () => {
    const assembler = new FrameAssembler('h264');
    const packets = keyframe(0, 1);
    expect(feed(assembler, packets)).toHaveLength(1);
    expect(feed(assembler, [packets[1], packets[3]])).toEqual([]);
    expect(feed(assembler, delta(4, 2))).toHaveLength(1);
  });

  it('starts at the first keyframe when it joins mid-stream', () => {
    const assembler = new FrameAssembler('h264');
    expect(feed(assembler, delta(50, 1))).toEqual([]);
    expect(assembler.needKeyframe).toBe(true);
    expect(feed(assembler, keyframe(51, 2)).map((unit) => unit.key)).toEqual([true]);
  });

  it('bounds the frames it holds while blocked', () => {
    const assembler = new FrameAssembler('h264', { maxPendingFrames: 3 });
    feed(assembler, keyframe(0, 1));
    // Sequence 4 is lost; four later frames pile up behind it.
    for (let index = 0; index < 4; index++) feed(assembler, delta(5 + index, 10 + index));
    expect(assembler.pendingFrames).toBeLessThanOrEqual(3);
    expect(assembler.needKeyframe).toBe(true);
  });
});

describe('FrameAssembler (H.265)', () => {
  it('marks IRAP access units as keyframes and collects VPS/SPS/PPS', () => {
    const assembler = new FrameAssembler('h265');
    const vps = h265Nal(32, 2);
    const hevcSps = h265Nal(33, 2);
    const hevcPps = h265Nal(34, 2);
    const units = feed(assembler, [
      ...frame(0, 1, [vps, hevcSps, hevcPps, h265Nal(19, 6)]),
      ...frame(4, 2, [h265Nal(1, 6)]),
    ]);
    expect(units.map((unit) => unit.key)).toEqual([true, false]);
    expect(units[0].paramSets).toEqual([vps, hevcSps, hevcPps]);
  });
});
